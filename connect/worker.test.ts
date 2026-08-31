import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./worker";

/**
 * What this service must never do.
 *
 * The tests worth having here are the refusals. A redirector that will bounce
 * to any address it is handed is an open redirect, and an authorisation code
 * spent on behalf of a page nobody authorised is somebody else's account. Both
 * are one missing check away, and neither shows up in ordinary use — the happy
 * path passes just as well with the checks taken out.
 */

const env: Env = {
  STRAVA_CLIENT_ID: "12345",
  STRAVA_CLIENT_SECRET: "shhh",
  ALLOWED_ORIGINS: "https://runlogapp.com,http://localhost:5173",
};

const ORIGIN = "https://connect.example.workers.dev";
const RETURN = "https://runlogapp.com/";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Strava's token endpoint, answering whatever the test needs it to. */
function stubStrava(status: number, body: unknown) {
  const calls: { url: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    calls.push({
      url: input.toString(),
      body: init?.body ? (JSON.parse(init.body as string) as unknown) : undefined,
    });
    return new Response(JSON.stringify(body), { status });
  });
  return calls;
}

function get(path: string, init?: RequestInit): Promise<Response> {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), env);
}

/** Runs a real /start so the tests work with a genuinely signed state. */
async function signedState(returnTo = RETURN, nonce = "abc123"): Promise<string> {
  const response = await get(
    `/start?return=${encodeURIComponent(returnTo)}&nonce=${nonce}`,
  );
  const location = new URL(response.headers.get("location") ?? "");
  return location.searchParams.get("state") ?? "";
}

function fragment(response: Response): { nonce?: string; tokens?: unknown; error?: string } {
  const hash = new URL(response.headers.get("location") ?? "").hash;
  const encoded = hash.slice("#strava=".length).replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as never;
}

describe("/start", () => {
  it("sends the browser to Strava asking only to read", async () => {
    const response = await get(`/start?return=${encodeURIComponent(RETURN)}&nonce=n1`);
    const location = new URL(response.headers.get("location") ?? "");

    expect(response.status).toBe(302);
    expect(location.origin + location.pathname).toBe("https://www.strava.com/oauth/authorize");
    expect(location.searchParams.get("scope")).toBe("activity:read_all");
    expect(location.searchParams.get("client_id")).toBe("12345");
    expect(location.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/callback`);
  });

  it("refuses a return address that is not on the allowlist", async () => {
    const response = await get(
      `/start?return=${encodeURIComponent("https://attacker.test/")}&nonce=n1`,
    );
    expect(response.status).toBe(403);
  });

  it("refuses an origin that merely looks like an allowed one", async () => {
    for (const bad of [
      "https://runlogapp.com.attacker.test/",
      "https://evil.runlogapp.com/",
      "http://runlogapp.com/",
      "javascript:alert(1)",
    ]) {
      const response = await get(`/start?return=${encodeURIComponent(bad)}&nonce=n1`);
      expect(response.status, bad).toBe(403);
    }
  });

  it("requires a nonce", async () => {
    const response = await get(`/start?return=${encodeURIComponent(RETURN)}`);
    expect(response.status).toBe(400);
  });
});

describe("/callback", () => {
  it("exchanges the code and hands the tokens back in the fragment", async () => {
    const state = await signedState();
    const calls = stubStrava(200, {
      access_token: "access",
      refresh_token: "refresh",
      expires_at: 1893456000,
      athlete: { id: 7, firstname: "Sam" },
    });

    const response = await get(
      `/callback?code=xyz&scope=read,activity:read_all&state=${encodeURIComponent(state)}`,
    );

    expect(calls[0].url).toBe("https://www.strava.com/oauth/token");
    expect(calls[0].body).toMatchObject({ code: "xyz", client_secret: "shhh" });

    const location = new URL(response.headers.get("location") ?? "");
    expect(location.origin).toBe("https://runlogapp.com");
    // The tokens are in the fragment and nowhere else: a query string would put
    // them in every access log between here and the browser.
    expect(location.search).toBe("");

    const payload = fragment(response);
    expect(payload.nonce).toBe("abc123");
    expect(payload.tokens).toMatchObject({
      accessToken: "access",
      refreshToken: "refresh",
      athleteId: 7,
      athleteName: "Sam",
    });
  });

  it("refuses a state it did not sign", async () => {
    const calls = stubStrava(200, {});
    const response = await get("/callback?code=xyz&state=made.up");
    expect(response.status).toBe(400);
    // And, crucially, the code was never spent.
    expect(calls).toHaveLength(0);
  });

  it("refuses a state whose return address has been edited", async () => {
    const state = await signedState();
    const [payload, signature] = state.split(".");
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      r: string;
    };
    decoded.r = "https://attacker.test/";
    const tampered = `${Buffer.from(JSON.stringify(decoded))
      .toString("base64url")
      .replace(/=+$/, "")}.${signature}`;

    const calls = stubStrava(200, {});
    const response = await get(`/callback?code=xyz&state=${encodeURIComponent(tampered)}`);
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("says so, on the page that asked, when permission was refused", async () => {
    const state = await signedState();
    const response = await get(
      `/callback?error=access_denied&state=${encodeURIComponent(state)}`,
    );
    expect(new URL(response.headers.get("location") ?? "").origin).toBe(
      "https://runlogapp.com",
    );
    expect(fragment(response).error).toMatch(/not given permission/);
  });

  it("does not spend the code when the read permission was left unticked", async () => {
    const state = await signedState();
    const calls = stubStrava(200, {});
    const response = await get(
      `/callback?code=xyz&scope=read&state=${encodeURIComponent(state)}`,
    );
    expect(calls).toHaveLength(0);
    expect(fragment(response).error).toMatch(/read your activities/);
  });
});

describe("/refresh", () => {
  const from = (origin: string, body: unknown) =>
    get("/refresh", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("renews a session and lets the page read the answer", async () => {
    stubStrava(200, {
      access_token: "new-access",
      refresh_token: "new-refresh",
      expires_at: 1893456000,
    });

    const response = await from("https://runlogapp.com", { refreshToken: "old" });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "https://runlogapp.com",
    );
    expect(response.headers.get("vary")).toBe("Origin");

    const body = (await response.json()) as { tokens: { accessToken: string } };
    expect(body.tokens.accessToken).toBe("new-access");
  });

  it("will not renew for a page that is not on the allowlist", async () => {
    const calls = stubStrava(200, {});
    const response = await from("https://attacker.test", { refreshToken: "old" });
    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("reports a dead grant as something to reconnect rather than retry", async () => {
    stubStrava(400, { message: "Bad Request" });
    const response = await from("https://runlogapp.com", { refreshToken: "revoked" });
    expect(response.status).toBe(401);
  });

  it("answers a preflight only for an allowed origin", async () => {
    const allowed = await get("/refresh", {
      method: "OPTIONS",
      headers: { origin: "http://localhost:5173" },
    });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");

    const refused = await get("/refresh", {
      method: "OPTIONS",
      headers: { origin: "https://attacker.test" },
    });
    expect(refused.status).toBe(403);
  });
});
