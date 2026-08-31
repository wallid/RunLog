/**
 * The parts of Strava's API this project models.
 *
 * Every field below is one something here actually reads. Strava returns a
 * great deal more, and none of it is described — so the shape of this file is
 * also the answer to "what does the run log know about my Strava account".
 */

/** An activity summary or detail, limited to the fields that get used. */
export interface StravaActivity {
  id: number;
  name: string;
  /** e.g. "Run", "TrailRun", "Workout". Newer and more specific than `type`. */
  sport_type?: string;
  type?: string;
  /** ISO 8601, UTC. `start_date_local` is the same instant with the offset applied. */
  start_date: string;
  start_date_local?: string;
  distance: number;
  moving_time: number;
  elapsed_time: number;
  total_elevation_gain?: number;
  average_speed?: number;
  average_heartrate?: number;
  max_heartrate?: number;
  average_cadence?: number;
  average_watts?: number;
  device_watts?: boolean;
  calories?: number;
  /**
   * The athlete's own notes on the activity.
   *
   * Returned by the detail endpoint only, so it is absent on everything that
   * came out of a list. Nothing in the browser reads it — it is here for the
   * `strava/` command line tool, which has to know what is already written
   * before it offers to write anything of its own.
   */
  description?: string | null;
  /** Typed in by hand on Strava, so there is nothing per-point to read. */
  manual?: boolean;
  trainer?: boolean;
}

export interface StravaLap {
  id: number;
  lap_index: number;
  name?: string;
  distance: number;
  moving_time: number;
  elapsed_time: number;
  /** Indexes the streams, not the clock. */
  start_index: number;
  end_index: number;
  average_speed?: number;
  average_heartrate?: number;
  average_cadence?: number;
}

/**
 * The per-point series.
 *
 * Every stream is the same length and indexed together, which is what makes
 * `time` usable as the clock for all of them. Any of them can be absent: a
 * treadmill run has no `latlng`, a watch worn without a strap has no
 * `heartrate`.
 */
export interface StravaStreams {
  time?: { data: number[] };
  distance?: { data: number[] };
  latlng?: { data: [number, number][] };
  altitude?: { data: number[] };
  velocity_smooth?: { data: number[] };
  heartrate?: { data: number[] };
  cadence?: { data: number[] };
  watts?: { data: number[] };
  moving?: { data: boolean[] };
}

/**
 * What gets kept for a run imported from Strava.
 *
 * The library stores the file a run arrived as and re-parses it on open, which
 * works because a FIT file is a complete record of the run. A run pulled over
 * an API has no file, so this is the stand-in: the three responses, exactly as
 * Strava sent them, in one JSON object.
 *
 * Keeping the responses rather than the adapted `RawActivity` is the same
 * decision the library makes everywhere else. It means an imported run
 * survives a change to the adapter — a unit corrected, a stream newly read —
 * and comes back out improved, instead of being frozen at whatever this code
 * understood on the day it was fetched. It also means the import is genuinely
 * offline afterwards: nothing is fetched again to reopen it.
 *
 * There is no timestamp in here, and that absence is load-bearing. A run's
 * identity in the library is the hash of its stored bytes, which is what lets a
 * re-import of the same export be recognised and skipped; a "fetched at" field
 * would make the same run pulled twice hash differently and file itself twice.
 * Strava's answer for a finished activity does not change, so the bytes are
 * stable and the second import is correctly a duplicate.
 */
export const STRAVA_PAYLOAD_FORMAT = "runlog.strava.v1";

export interface StravaPayload {
  /** First key on purpose: it is what the format sniffer looks for. */
  format: typeof STRAVA_PAYLOAD_FORMAT;
  activity: StravaActivity;
  streams: StravaStreams;
  laps: StravaLap[];
}
