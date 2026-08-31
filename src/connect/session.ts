import { CONNECT_URL, connectAvailable } from "./config";

/**
 * The Strava connection, as this browser holds it.
 *
 * The tokens live here and nowhere else. They arrive in the fragment of the
 * redirect back from the sign-in service — a fragment is never sent to a
 * server, the same property the share links rely on — and they are kept in this
 * browser's local storage, next to the runs they are for.
 *
 * Nothing about a run passes through the service. Once there is a token here,
 * the page talks to Strava directly: their API allows a browser to call it, so
 * the activity list and the per-point streams go from strava.com to this tab
 * and stop there. The service exists only for the two calls that need the
 * application secret, which is the exchange and the renewal.
 *
 * Signing out clears this and asks Strava to forget the grant. What it cannot
 * do is un-import a run that was already read — those are in the library, and
 * they are removed from the library, which is where the reader put them.
 */

const KEY = "runlog.strava.session";
/** Survives the redirect to Strava and back, and no longer. */
const NONCE_KEY = "runlog.strava.nonce";

export interface StravaSession {
  accessToken: string;
  refreshToken: string;
  /** Unix seconds. Strava's own field, under Strava's own meaning. */
  expiresAt: number;
  athleteId?: number;
  athleteName?: string;
  scope?: string;
}

export class ConnectError extends Error {
  /** True when the fix is to connect again rather than to try again. */
  readonly reconnect: boolean;
  constructor(message: string, reconnect = false) {
    super(message);
    this.name = "ConnectError";
    this.reconnect = reconnect;
  }
}

/* -------------------------------------------------------------------------- */
/* Storage                                                                     */
/* -------------------------------------------------------------------------- */

export function readSession(): StravaSession | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StravaSession>;
    if (typeof parsed.accessToken !== "string" || typeof parsed.refreshToken !== "string") {
      return null;
    }
    return {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      expiresAt: typeof parsed.expiresAt === "number" ? parsed.expiresAt : 0,
      ...(typeof parsed.athleteId === "number" ? { athleteId: parsed.athleteId } : {}),
      ...(typeof parsed.athleteName === "string" ? { athleteName: parsed.athleteName } : {}),
      ...(typeof parsed.scope === "string" ? { scope: parsed.scope } : {}),
    };
  } catch {
    // Storage refused, or something else wrote nonsense to the key. Either way
    // there is nobody connected, which is a state this handles already.
    return null;
  }
}

export function writeSession(session: StravaSession): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(session));
  } catch {
    // A private window with storage disabled can still import a run; it just
    // has to connect again next time. Not worth an error the reader can act on.
  }
}

export function forgetSession(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Nothing to do, and nothing that depends on it.
  }
}

/* -------------------------------------------------------------------------- */
/* Signing in                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Leaves for Strava's consent screen.
 *
 * The nonce is this tab's proof that the answer belongs to a sign-in it
 * actually started: the service signs it into the OAuth state and hands it back
 * in the fragment, and `consumeRedirect` refuses anything that does not match.
 */
export function beginSignIn(): void {
  if (!connectAvailable()) return;

  const nonce = randomHex();
  try {
    window.sessionStorage.setItem(NONCE_KEY, nonce);
  } catch {
    // Without somewhere to keep it there is no way to recognise the answer, and
    // accepting an unrecognised one is the thing the nonce exists to prevent.
    throw new ConnectError(
      "This browser will not keep the temporary value needed to sign in to Strava. Private browsing usually causes that.",
    );
  }

  // Back to the page as it is now, minus any fragment: the return address is
  // where the tokens are delivered, and anything already in the hash would be
  // overwritten by them.
  const returnTo = `${window.location.origin}${window.location.pathname}${window.location.search}`;

  const url = new URL(`${CONNECT_URL}/start`);
  url.searchParams.set("return", returnTo);
  url.searchParams.set("nonce", nonce);
  window.location.assign(url.toString());
}

export interface RedirectResult {
  session?: StravaSession;
  error?: string;
}

/**
 * Reads the answer out of the fragment, if this load is one.
 *
 * Returns null on every ordinary visit, which is nearly every visit. When it is
 * a return, the fragment is wiped from the address bar before anything else
 * happens — an access token in a URL is a token in the back button, in a
 * bookmark and in whatever the reader pastes to a friend.
 */
export function consumeRedirect(): RedirectResult | null {
  const hash = window.location.hash;
  if (!hash.startsWith("#strava=")) return null;

  const encoded = hash.slice("#strava=".length);
  clearFragment();

  let payload: { nonce?: string; tokens?: StravaSession; error?: string };
  try {
    payload = JSON.parse(new TextDecoder().decode(decodeBase64Url(encoded))) as typeof payload;
  } catch {
    return { error: "Strava's answer could not be read." };
  }

  const expected = takeNonce();

  if (!expected || payload.nonce !== expected) {
    return { error: "That Strava answer did not belong to a sign-in from this tab." };
  }
  if (payload.error) return { error: payload.error };
  if (!payload.tokens?.accessToken) {
    return { error: "Strava sent no usable answer." };
  }

  writeSession(payload.tokens);
  return { session: payload.tokens };
}

/**
 * Reads the nonce and spends it in the same breath.
 *
 * Spent whether or not the answer turns out to be good, so that a fragment
 * replayed from the back button — or sent to somebody by a stranger — cannot
 * be accepted a second time.
 */
function takeNonce(): string | null {
  try {
    const nonce = window.sessionStorage.getItem(NONCE_KEY);
    window.sessionStorage.removeItem(NONCE_KEY);
    return nonce;
  } catch {
    return null;
  }
}

/** Takes the fragment out of the address bar without adding a history entry. */
function clearFragment(): void {
  const clean = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState(window.history.state, "", clean);
}

/* -------------------------------------------------------------------------- */
/* Keeping it valid                                                            */
/* -------------------------------------------------------------------------- */

/**
 * An access token that will still be valid when it arrives.
 *
 * Renewed a minute early, because Strava's clock and this machine's are not the
 * same clock and a token that expires between the check and the request is a
 * confusing 401 in the middle of an unrelated download.
 */
export async function accessToken(): Promise<string> {
  const session = readSession();
  if (!session) throw new ConnectError("Not connected to Strava.", true);

  const now = Math.floor(Date.now() / 1000);
  if (session.expiresAt > now + 60) return session.accessToken;

  const response = await fetch(`${CONNECT_URL}/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ refreshToken: session.refreshToken }),
  }).catch(() => null);

  if (!response) {
    throw new ConnectError("The Strava connection could not be renewed — the network refused.");
  }

  const body = (await response.json().catch(() => ({}))) as {
    tokens?: StravaSession;
    error?: string;
  };

  if (!response.ok || !body.tokens) {
    const reconnect = response.status === 401;
    if (reconnect) forgetSession();
    throw new ConnectError(
      body.error ?? "The Strava connection could not be renewed.",
      reconnect,
    );
  }

  // The athlete and the granted scope do not come back on a renewal, so what
  // was already known about them stands.
  const renewed: StravaSession = { ...session, ...body.tokens };
  writeSession(renewed);
  return renewed.accessToken;
}

/**
 * Disconnects.
 *
 * Strava is asked to drop the grant, so the connection disappears from
 * strava.com/settings/apps rather than lingering there as something the runner
 * has to go and tidy up. That call is best effort: a failure to reach Strava
 * must not leave a token sitting in this browser, so the local copy goes
 * either way and it goes first.
 */
export async function signOut(): Promise<void> {
  const session = readSession();
  forgetSession();
  if (!session) return;

  await fetch("https://www.strava.com/oauth/deauthorize", {
    method: "POST",
    headers: { authorization: `Bearer ${session.accessToken}` },
  }).catch(() => {
    // Nothing to report: the token this browser held is already gone.
  });
}

/* -------------------------------------------------------------------------- */
/* Small things                                                                */
/* -------------------------------------------------------------------------- */

function randomHex(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function decodeBase64Url(text: string): Uint8Array {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
