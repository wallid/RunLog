// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accessToken,
  beginSignIn,
  consumeRedirect,
  forgetSession,
  readSession,
  writeSession,
  ConnectError,
} from "./session";

/**
 * The browser's half of the sign-in.
 *
 * What is worth testing here is what the page refuses. An answer arriving in
 * the address bar is not evidence of anything on its own — anybody can send
 * somebody a link with a fragment on it — so the nonce is what makes it this
 * tab's own answer, and a page that accepted a fragment without checking it
 * would connect a stranger's Strava account to somebody's browser.
 */

const NONCE_KEY = "runlog.strava.nonce";

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function setHash(payload: unknown): void {
  window.location.hash = `#strava=${encode(payload)}`;
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("consumeRedirect", () => {
  it("does nothing on an ordinary visit", () => {
    expect(consumeRedirect()).toBeNull();
  });

  it("refuses an answer this tab did not ask for", () => {
    setHash({ nonce: "somebody-elses", tokens: { accessToken: "a", refreshToken: "b" } });

    const result = consumeRedirect();

    expect(result?.error).toMatch(/did not belong/);
    expect(readSession()).toBeNull();
  });

  it("refuses an answer whose nonce has already been spent", () => {
    window.sessionStorage.setItem(NONCE_KEY, "n1");
    setHash({ nonce: "n1", tokens: { accessToken: "a", refreshToken: "b", expiresAt: 1 } });
    expect(consumeRedirect()?.session).toBeDefined();

    // A second load of the same link, replayed from history or from a friend.
    forgetSession();
    setHash({ nonce: "n1", tokens: { accessToken: "a", refreshToken: "b", expiresAt: 1 } });
    expect(consumeRedirect()?.error).toMatch(/did not belong/);
    expect(readSession()).toBeNull();
  });

  it("keeps the session and takes the tokens out of the address bar", () => {
    window.sessionStorage.setItem(NONCE_KEY, "n1");
    setHash({
      nonce: "n1",
      tokens: { accessToken: "access", refreshToken: "refresh", expiresAt: 99, athleteName: "Sam" },
    });

    const result = consumeRedirect();

    expect(result?.session?.accessToken).toBe("access");
    expect(readSession()?.athleteName).toBe("Sam");
    // The fragment is gone, so the token is not in the history entry, the next
    // bookmark or the next screenshot.
    expect(window.location.hash).toBe("");
  });

  it("passes on a refusal from Strava without connecting anything", () => {
    window.sessionStorage.setItem(NONCE_KEY, "n1");
    setHash({ nonce: "n1", error: "Strava was not given permission." });

    expect(consumeRedirect()?.error).toBe("Strava was not given permission.");
    expect(readSession()).toBeNull();
  });
});

describe("accessToken", () => {
  it("refuses to invent one when nobody is connected", async () => {
    await expect(accessToken()).rejects.toBeInstanceOf(ConnectError);
  });

  it("uses the token it has while it is still good", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    writeSession({
      accessToken: "good",
      refreshToken: "r",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });

    expect(await accessToken()).toBe("good");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("renews one that is about to expire, and keeps what a renewal does not return", async () => {
    vi.stubGlobal("fetch", async () =>
      new Response(
        JSON.stringify({
          tokens: { accessToken: "fresh", refreshToken: "r2", expiresAt: 2000000000 },
        }),
        { status: 200 },
      ),
    );
    writeSession({
      accessToken: "stale",
      refreshToken: "r1",
      // Inside the minute of margin: renewed rather than used.
      expiresAt: Math.floor(Date.now() / 1000) + 30,
      athleteName: "Sam",
    });

    expect(await accessToken()).toBe("fresh");
    expect(readSession()).toMatchObject({
      accessToken: "fresh",
      refreshToken: "r2",
      athleteName: "Sam",
    });
  });

  it("drops a grant that has been revoked, rather than retrying it forever", async () => {
    vi.stubGlobal("fetch", async () =>
      new Response(JSON.stringify({ error: "gone" }), { status: 401 }),
    );
    writeSession({ accessToken: "dead", refreshToken: "r", expiresAt: 0 });

    await expect(accessToken()).rejects.toMatchObject({ reconnect: true });
    expect(readSession()).toBeNull();
  });
});

describe("beginSignIn", () => {
  it("does nothing at all in a build with no sign-in service", () => {
    // VITE_CONNECT_URL is unset under test, which is the same state a fork or a
    // preview build is in: the feature is absent rather than broken.
    expect(() => beginSignIn()).not.toThrow();
    expect(window.sessionStorage.getItem(NONCE_KEY)).toBeNull();
  });
});
