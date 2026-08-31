/**
 * Where the sign-in service lives, and whether there is one.
 *
 * Set at build time. A build with no `VITE_CONNECT_URL` has no Strava import at
 * all: the button is not rendered, no code for it is reached, and the page
 * behaves exactly as it did before the feature existed. That is the default on
 * purpose — a fork, a local checkout or a preview build should not offer to
 * connect to an account through somebody else's service.
 *
 *   VITE_CONNECT_URL=https://runlog-connect.<subdomain>.workers.dev npm run build
 *
 * See `connect/README.md` for deploying the service the URL points at.
 */

const configured = (import.meta.env.VITE_CONNECT_URL ?? "").trim().replace(/\/+$/, "");

export const CONNECT_URL = configured;

/** Whether this build can offer Strava at all. */
export function connectAvailable(): boolean {
  return CONNECT_URL.length > 0;
}

/** Where a runner goes to withdraw the permission entirely. */
export const STRAVA_SETTINGS_URL = "https://www.strava.com/settings/apps";
