import { ParseError } from "../types";
import { STRAVA_PAYLOAD_FORMAT, type StravaPayload } from "./types";

/**
 * The stand-in for a file, for runs that never were one.
 *
 * The library keeps the bytes a run arrived as and re-parses them on open. A
 * run pulled from Strava has no bytes of its own, so it gets these: the three
 * API responses in a single JSON object, which is then treated exactly like a
 * FIT file — hashed for identity, stored, listed, re-read, deleted.
 */

/** Wraps the responses as the "file" this run will be kept as. */
export function stravaBlob(payload: StravaPayload): Blob {
  // Written key by key rather than from a spread, so the bytes for a given run
  // are the same every time it is pulled. See the note on `StravaPayload`.
  const ordered = {
    format: payload.format,
    activity: payload.activity,
    streams: payload.streams,
    laps: payload.laps,
  };
  return new Blob([JSON.stringify(ordered)], { type: "application/json" });
}

/**
 * What the run is called in the library's file column.
 *
 * The activity id is in it on purpose: two runs on the same morning are
 * otherwise indistinguishable in a list, and the id is the one thing that takes
 * somebody straight back to the activity on Strava.
 */
export function stravaFileName(activityId: number): string {
  return `strava-${activityId}.strava.json`;
}

/** Reads bytes back as a payload, refusing anything that is not one. */
export function readStravaPayload(text: string): StravaPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ParseError("That run could not be read back.", "malformed");
  }

  const payload = parsed as Partial<StravaPayload>;
  if (payload?.format !== STRAVA_PAYLOAD_FORMAT) {
    throw new ParseError("That is not a run this page saved from Strava.", "unsupported");
  }
  if (!payload.activity || !payload.streams) {
    throw new ParseError("That saved Strava run is incomplete.", "malformed");
  }

  return {
    format: STRAVA_PAYLOAD_FORMAT,
    activity: payload.activity,
    streams: payload.streams,
    laps: payload.laps ?? [],
  };
}
