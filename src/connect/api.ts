import {
  STRAVA_PAYLOAD_FORMAT,
  type StravaActivity,
  type StravaLap,
  type StravaPayload,
  type StravaStreams,
} from "@/parsers/strava/types";
import { accessToken, ConnectError, forgetSession } from "./session";

/**
 * Strava, called from the browser.
 *
 * Their API sends `access-control-allow-origin: *` and accepts an
 * `authorization` header cross-origin, which is the fact this whole feature
 * rests on: the run data goes from strava.com to this tab and touches nothing
 * in between. There is no proxy, no server-side fetch and no copy of anybody's
 * activities anywhere but the browser that asked for them.
 *
 * The one thing that cannot work this way is the token exchange, because it
 * needs the application secret. That is `connect/worker.ts`, and it is the only
 * request in this feature that goes anywhere other than Strava.
 */

const BASE = "https://www.strava.com/api/v3";

/**
 * The streams worth asking for.
 *
 * `grade_smooth` is deliberately absent: gradient is computed from elevation
 * and distance by the pipeline, from the same numbers, and a second opinion on
 * it that only some runs carry would be a source of quiet disagreement between
 * two runs of the same hill.
 */
const STREAM_KEYS = [
  "time",
  "distance",
  "latlng",
  "altitude",
  "velocity_smooth",
  "heartrate",
  "cadence",
  "watts",
  "moving",
].join(",");

async function call<T>(path: string, query?: Record<string, string>): Promise<T> {
  const token = await accessToken();
  const url = new URL(`${BASE}${path}`);
  for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);

  const response = await fetch(url, {
    headers: { authorization: `Bearer ${token}` },
  }).catch(() => null);

  if (!response) {
    throw new ConnectError("Strava could not be reached. Check the connection and try again.");
  }

  if (response.status === 401) {
    // The grant has gone — revoked at strava.com/settings/apps, most likely.
    // Keeping the dead token would only produce the same failure next time.
    forgetSession();
    throw new ConnectError("Strava no longer accepts this connection.", true);
  }
  if (response.status === 429) {
    throw new ConnectError(
      "Strava's rate limit has been reached. It resets on the quarter hour.",
    );
  }
  if (response.status === 404) {
    throw new ConnectError("Strava has no such activity, or it belongs to somebody else.");
  }
  if (!response.ok) {
    throw new ConnectError(`Strava returned an error (${response.status}).`);
  }

  return (await response.json()) as T;
}

/** How many activities are asked for at a time. */
export const PAGE_SIZE = 30;

/**
 * A page of the athlete's own activities, newest first.
 *
 * Everything is returned, not only the runs: a page filtered down to runs would
 * make "load more" behave unpredictably — thirty fetched, four shown — and the
 * caller is better placed to decide what to do with a ride than this is.
 */
export function listActivities(page: number): Promise<StravaActivity[]> {
  return call<StravaActivity[]>("/athlete/activities", {
    per_page: String(PAGE_SIZE),
    page: String(page),
  });
}

/**
 * Everything needed to read one run, in three calls.
 *
 * Made together because a run is not usable without its streams, and a partial
 * fetch would be stored as a run with holes in it. Laps are optional — an
 * activity with none returns an empty list rather than failing — but they are
 * what the interval analysis prefers over its own inference, so they are worth
 * the third call.
 */
export async function fetchRun(id: number): Promise<StravaPayload> {
  const [activity, streams, laps] = await Promise.all([
    call<StravaActivity>(`/activities/${id}`),
    call<StravaStreams>(`/activities/${id}/streams`, {
      keys: STREAM_KEYS,
      key_by_type: "true",
    }),
    call<StravaLap[]>(`/activities/${id}/laps`).catch(() => [] as StravaLap[]),
  ]);

  return { format: STRAVA_PAYLOAD_FORMAT, activity, streams, laps };
}
