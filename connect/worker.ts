/**
 * Run Log Connect — the Strava sign-in service.
 *
 * A separate application from the run log site and from the `strava/` command
 * line tool, with its own Strava API registration, its own deployment and its
 * own credentials. Nothing here is shared with either: this one only ever
 * *reads*, and asks for a scope that cannot write, so a mistake in it cannot
 * rename anybody's activity.
 *
 * ## Why a server exists at all
 *
 * It exists for exactly one reason, and it is worth being precise about it,
 * because the rest of this project makes a point of having no server.
 *
 * Strava's token endpoint requires the application's **client secret**. A
 * secret shipped inside a web page is not a secret, so the two calls that need
 * it — trading an authorisation code for tokens, and refreshing them later —
 * have to happen somewhere the browser cannot read. That is all this does.
 *
 * Everything else goes straight from the browser to Strava. Their API sends
 * `access-control-allow-origin: *` and accepts an `authorization` header
 * cross-origin, so listing activities and downloading the per-point streams —
 * the actual run data, the part worth protecting — never passes through here.
 * There is no database, no session store and no log of what anyone opened. The
 * only thing this service ever sees is an opaque code and the tokens Strava
 * hands back for it, in memory, for the length of one request.
 *
 * ## Where the tokens end up
 *
 * In the browser that asked for them, delivered in the URL **fragment** of the
 * redirect back. A fragment is not sent to any server — the same property the
 * share links in `src/share` rely on to keep an encryption key off the wire —
 * and the page wipes it out of the address bar as soon as it has read it.
 *
 * ## The two things that need guarding
 *
 * An OAuth redirector is an open redirect if it will bounce to any URL it is
 * handed, and a stolen authorisation code is a working sign-in. So:
 *
 *   - `return` is checked against ALLOWED_ORIGINS, twice — once on the way out
 *     and again on the way back, because the second check is the one that runs
 *     with a code in hand.
 *   - `state` is signed. It carries the return URL and the browser's nonce, and
 *     a tampered one is rejected before the code is spent.
 */

export interface Env {
  /** The Strava application's numeric id. Public; it appears in the sign-in URL. */
  STRAVA_CLIENT_ID: string;
  /** The application's secret. A Wrangler secret, never a var. */
  STRAVA_CLIENT_SECRET: string;
  /**
   * Comma-separated origins allowed to start a sign-in and receive the tokens.
   *
   * Every entry is matched whole, scheme included. There is no wildcard and no
   * suffix matching on purpose: `https://runlog.example.com` and
   * `https://runlog.example.com.attacker.test` differ by a suffix.
   */
  ALLOWED_ORIGINS: string;
}

const AUTHORIZE_URL = "https://www.strava.com/oauth/authorize";
const TOKEN_URL = "https://www.strava.com/oauth/token";

/**
 * Read, including activities marked "Only You", and nothing else.
 *
 * `activity:read_all` rather than `activity:read` because the narrower one
 * cannot see a private run, and somebody who has kept their runs private is
 * exactly the person a page that uploads nothing was built for.
 *
 * There is deliberately no `activity:write` — nothing this service or the page
 * behind it does needs it, and no code in either calls a writing endpoint.
 *
 * One caveat, and it is the price of sharing a Strava application with the
 * command line tool in `strava/`. Permission on Strava is granted per
 * application and per athlete, not per request: an athlete who has already let
 * the CLI have `activity:write` has granted it to *this* application, and a
 * token issued afterwards can carry that grant whatever this asks for. So the
 * honest claim is the one the page makes — this asks only to read, and never
 * writes — rather than "it could not write if it tried". Anybody who wants the
 * stronger guarantee registers a second application for this service and puts
 * its id and secret here; nothing else changes.
 */
const SCOPE = "activity:read_all";

/** How long a signed state stays valid. Long enough to read a consent screen. */
const STATE_TTL_S = 15 * 60;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    try {
      switch (`${request.method} ${url.pathname}`) {
        case "GET /start":
          return await start(url, env);
        case "GET /callback":
          return await callback(url, env);
        case "POST /refresh":
          return await refresh(request, env);
        case "OPTIONS /refresh":
          return preflight(request, env);
        case "GET /":
          return about();
        default:
          return new Response("Not found.\n", { status: 404 });
      }
    } catch (error) {
      // Nothing in here is worth showing a stranger: the messages that matter
      // to a person are the ones handed back through the redirect. A thrown
      // error is a bug in this service.
      console.error(error);
      return new Response("Something went wrong.\n", { status: 500 });
    }
  },
};

/**
 * Sends the browser to Strava's consent screen.
 *
 * The `return` URL is where the tokens will be delivered, and it is checked
 * here so that a bad one fails plainly on a page nobody has authorised yet,
 * rather than after Strava has issued a code.
 */
async function start(url: URL, env: Env): Promise<Response> {
  const returnTo = url.searchParams.get("return");
  const nonce = url.searchParams.get("nonce");

  if (!returnTo || !nonce) {
    return new Response("Both `return` and `nonce` are required.\n", { status: 400 });
  }
  if (!allowed(returnTo, env)) {
    return new Response("That return address is not allowed by this service.\n", {
      status: 403,
    });
  }

  const state = await sign({ r: returnTo, n: nonce, t: nowSeconds() }, env);

  const authorize = new URL(AUTHORIZE_URL);
  authorize.searchParams.set("client_id", env.STRAVA_CLIENT_ID);
  authorize.searchParams.set("redirect_uri", `${url.origin}/callback`);
  authorize.searchParams.set("response_type", "code");
  // "auto" rather than "force": somebody who has already agreed once should not
  // have to agree again every time they come back to import a run. A person who
  // wants to change what they granted does it at strava.com/settings/apps, and
  // the sign-out in the page sends them there.
  authorize.searchParams.set("approval_prompt", "auto");
  authorize.searchParams.set("scope", SCOPE);
  authorize.searchParams.set("state", state);

  return Response.redirect(authorize.toString(), 302);
}

/**
 * Takes the code Strava sent back and hands the tokens to the browser.
 *
 * Every failure past this point redirects to the page the person started from
 * with a message in the fragment, rather than leaving them on a bare error from
 * a hostname they have never heard of. The one exception is a state that does
 * not verify — there is then no return address worth trusting.
 */
async function callback(url: URL, env: Env): Promise<Response> {
  const state = url.searchParams.get("state");
  const verified = state ? await verify(state, env) : null;

  if (!verified) {
    return new Response(
      "That sign-in did not come from a request this service made.\n",
      { status: 400 },
    );
  }
  // Checked again with a code in hand: the allowlist may have changed since the
  // state was signed, and this is the check that actually gates the tokens.
  if (!allowed(verified.r, env)) {
    return new Response("That return address is not allowed by this service.\n", {
      status: 403,
    });
  }

  const denied = url.searchParams.get("error");
  if (denied) {
    return back(verified, {
      error:
        denied === "access_denied"
          ? "Strava was not given permission, so nothing was connected."
          : `Strava declined the sign-in (${denied}).`,
    });
  }

  const code = url.searchParams.get("code");
  if (!code) {
    return back(verified, { error: "Strava sent no authorisation code." });
  }

  // What was actually granted, which can be less than what was asked for: the
  // consent screen has a tick box per permission and it can be left unticked.
  const granted = (url.searchParams.get("scope") ?? "").split(",");
  if (!granted.includes("activity:read_all")) {
    return back(verified, {
      error:
        "Permission to read your activities was not granted, so there is nothing to import. " +
        "Try again and leave the tick box for viewing your activities on.",
    });
  }

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_id: env.STRAVA_CLIENT_ID,
      client_secret: env.STRAVA_CLIENT_SECRET,
      code,
      grant_type: "authorization_code",
    }),
  });

  if (!response.ok) {
    return back(verified, {
      error: `Strava refused to complete the sign-in (${response.status}).`,
    });
  }

  const body = (await response.json()) as TokenResponse;
  return back(verified, { tokens: toSession(body, granted.join(",")) });
}

/**
 * Trades a refresh token for a fresh pair.
 *
 * The browser holds the refresh token and sends it here when its access token
 * is about to expire; this adds the secret and passes the answer straight back.
 * Nothing is stored — a refresh is as stateless as the exchange above.
 */
async function refresh(request: Request, env: Env): Promise<Response> {
  const origin = request.headers.get("origin");
  if (!origin || !allowedOrigin(origin, env)) {
    return json({ error: "This service is not available from that page." }, 403, origin, env);
  }

  let refreshToken: unknown;
  try {
    ({ refreshToken } = (await request.json()) as { refreshToken?: unknown });
  } catch {
    return json({ error: "Expected a JSON body." }, 400, origin, env);
  }
  if (typeof refreshToken !== "string" || refreshToken.length === 0) {
    return json({ error: "No refresh token was sent." }, 400, origin, env);
  }

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_id: env.STRAVA_CLIENT_ID,
      client_secret: env.STRAVA_CLIENT_SECRET,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });

  if (!response.ok) {
    // 400 from Strava here means the grant is gone — revoked at
    // strava.com/settings/apps, or the application's credentials changed. The
    // page reads this status as "sign in again" rather than "try later".
    return json(
      {
        error:
          "Strava would not renew the connection. It may have been revoked; connecting again will fix it.",
      },
      response.status === 400 || response.status === 401 ? 401 : 502,
      origin,
      env,
    );
  }

  const body = (await response.json()) as TokenResponse;
  return json({ tokens: toSession(body) }, 200, origin, env);
}

/** What the browser keeps. Deliberately the whole of what this service returns. */
interface Session {
  accessToken: string;
  refreshToken: string;
  /** Unix seconds, Strava's own field, kept under Strava's own meaning. */
  expiresAt: number;
  athleteId?: number;
  athleteName?: string;
  scope?: string;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  scope?: string;
  athlete?: { id?: number; firstname?: string; username?: string };
}

function toSession(body: TokenResponse, scope?: string): Session {
  const name = body.athlete?.firstname ?? body.athlete?.username;
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: body.expires_at,
    // A refresh response carries no athlete and no scope; the page keeps the
    // ones it already had rather than being told they are now unknown.
    ...(body.athlete?.id !== undefined ? { athleteId: body.athlete.id } : {}),
    ...(name ? { athleteName: name } : {}),
    ...(scope ?? body.scope ? { scope: scope ?? body.scope } : {}),
  };
}

/**
 * The redirect home, carrying the outcome in the fragment.
 *
 * The fragment rather than the query string, and it is the whole point: a
 * fragment is never sent to a server, so the tokens reach the tab that asked
 * for them without being written into anybody's access log — not Cloudflare's,
 * not the site's, not a proxy's in between.
 */
function back(state: SignedState, result: { tokens?: Session; error?: string }): Response {
  const target = new URL(state.r);
  target.hash = `strava=${encodeBase64Url(
    new TextEncoder().encode(JSON.stringify({ nonce: state.n, ...result })),
  )}`;
  return Response.redirect(target.toString(), 302);
}

/**
 * What somebody sees if they type this hostname in.
 *
 * They will, and they did: this service has a memorable-looking address and
 * does nothing a person can use. A plain-text description was the honest answer
 * and the wrong one — anybody who lands here is looking for something, and the
 * two things they could be looking for are one line away. So it says what this
 * is in a sentence and then points at both.
 */
function about(): Response {
  return new Response(
    `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Run Log Connect</title>
<meta name="robots" content="noindex">
<style>
  :root { color-scheme: light dark; --page:#f4f3f1; --card:#fff; --ink:#17171a; --muted:#5f5f66; --accent:#fc5200; --line:#ebe9e6; }
  @media (prefers-color-scheme: dark) { :root { --page:#101013; --card:#17171a; --ink:#f0eeea; --muted:#a3a3ad; --line:#26262c; } }
  body { margin:0; background:var(--page); color:var(--ink); font:16px/1.6 "Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
  main { max-width:34rem; margin:0 auto; padding:4rem 1.25rem; }
  h1 { font-size:1.4rem; letter-spacing:-.024em; margin:0 0 .5rem; }
  p { color:var(--muted); margin:0 0 1.5rem; }
  a.card { display:block; background:var(--card); border-radius:14px; padding:1rem 1.2rem; margin:0 0 .75rem;
           text-decoration:none; color:inherit; border:1px solid var(--line); }
  a.card:hover { border-color:var(--accent); }
  a.card strong { display:block; }
  a.card span { color:var(--muted); font-size:.9rem; }
  footer { color:var(--muted); font-size:.85rem; margin-top:2rem; }
</style>
</head><body><main>
  <h1>There is nothing to use here.</h1>
  <p>
    This address is the plumbing behind signing in to Strava — it holds one
    secret and does one thing with it. You are probably after one of these.
  </p>

  <a class="card" href="https://titles.runlogapp.com">
    <strong>Run Log Titles →</strong>
    <span>Tell it what your week looks like, and your Strava uploads name themselves.</span>
  </a>

  <a class="card" href="https://runlogapp.com">
    <strong>Run Log →</strong>
    <span>Drop in a run and read what actually happened in it. Free, and entirely in your browser.</span>
  </a>

  <footer>
    If you meant to be here: this service performs the two Strava calls that need
    an application secret, and nothing else. No accounts, no database, and no
    copy of anybody\u2019s runs \u2014 those go straight from the browser to Strava.
  </footer>
</main></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

/* -------------------------------------------------------------------------- */
/* Origins                                                                     */
/* -------------------------------------------------------------------------- */

function origins(env: Env): string[] {
  return env.ALLOWED_ORIGINS.split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function allowedOrigin(origin: string, env: Env): boolean {
  return origins(env).includes(origin);
}

/** Whether a whole return URL may be redirected to. Matched by origin. */
function allowed(returnTo: string, env: Env): boolean {
  let parsed: URL;
  try {
    parsed = new URL(returnTo);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
  return allowedOrigin(parsed.origin, env);
}

/* -------------------------------------------------------------------------- */
/* CORS                                                                        */
/* -------------------------------------------------------------------------- */

function preflight(request: Request, env: Env): Response {
  const origin = request.headers.get("origin");
  if (!origin || !allowedOrigin(origin, env)) return new Response(null, { status: 403 });
  return new Response(null, { status: 204, headers: corsHeaders(origin) });
}

function corsHeaders(origin: string): Record<string, string> {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
    // The allowlist means the answer differs per caller, so a shared cache must
    // not hand one origin's response to another.
    vary: "Origin",
  };
}

function json(body: unknown, status: number, origin: string | null, env: Env): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...(origin && allowedOrigin(origin, env) ? corsHeaders(origin) : {}),
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Signed state                                                                */
/* -------------------------------------------------------------------------- */

interface SignedState {
  /** Where to send the browser back to. */
  r: string;
  /** The browser's own nonce, echoed back so it can recognise its own attempt. */
  n: string;
  /** Issued at, unix seconds. */
  t: number;
}

/**
 * The signing key, derived from the client secret.
 *
 * Derived rather than configured separately so that setting this service up is
 * two values and not three. It is a distinct key — SHA-256 of the secret, not
 * the secret itself — so a signature can never be mistaken for, or used as,
 * the credential it came from.
 */
async function key(env: Env): Promise<CryptoKey> {
  const material = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(env.STRAVA_CLIENT_SECRET),
  );
  return crypto.subtle.importKey("raw", material, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

async function sign(state: SignedState, env: Env): Promise<string> {
  const payload = encodeBase64Url(new TextEncoder().encode(JSON.stringify(state)));
  const signature = await crypto.subtle.sign(
    "HMAC",
    await key(env),
    new TextEncoder().encode(payload),
  );
  return `${payload}.${encodeBase64Url(new Uint8Array(signature))}`;
}

async function verify(state: string, env: Env): Promise<SignedState | null> {
  const dot = state.lastIndexOf(".");
  if (dot <= 0) return null;

  const payload = state.slice(0, dot);
  let signature: Uint8Array<ArrayBuffer>;
  try {
    signature = decodeBase64Url(state.slice(dot + 1));
  } catch {
    return null;
  }

  const ok = await crypto.subtle.verify(
    "HMAC",
    await key(env),
    signature,
    new TextEncoder().encode(payload),
  );
  if (!ok) return null;

  let parsed: SignedState;
  try {
    parsed = JSON.parse(new TextDecoder().decode(decodeBase64Url(payload))) as SignedState;
  } catch {
    return null;
  }
  if (typeof parsed?.r !== "string" || typeof parsed?.n !== "string") return null;
  // An expired state is a sign-in somebody walked away from. Spending its code
  // now would connect an account nobody is currently sitting in front of.
  if (typeof parsed.t !== "number" || nowSeconds() - parsed.t > STATE_TTL_S) return null;

  return parsed;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/* -------------------------------------------------------------------------- */
/* base64url                                                                   */
/* -------------------------------------------------------------------------- */

export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  // Backed by an explicit ArrayBuffer rather than the default: the WebCrypto
  // signatures want one that cannot be a SharedArrayBuffer, and a plain
  // `new Uint8Array(n)` is not that type as far as TypeScript is concerned.
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
