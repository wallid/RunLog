import { ParseError } from "../types";
import type { RawActivity, RawLap, RawSample, RawTimerEvent } from "../types";
import {
  STRAVA_PAYLOAD_FORMAT,
  type StravaActivity,
  type StravaLap,
  type StravaPayload,
  type StravaStreams,
} from "./types";

/**
 * Strava's arrays, turned into the shape the analysis already reads.
 *
 * This is the whole of the integration, and it is deliberately the only new
 * modelling the feature needs. Splits, drift, best efforts, consistency,
 * climbs, stops and the run-type classifier were all written against
 * `RawActivity` and do not know or care that this one arrived over HTTP instead
 * of off a watch. A third supplier should cost an adapter, not a second
 * pipeline — which is why `ActivitySource` names Strava alongside the two file
 * formats rather than having it pretend to be a FIT file.
 *
 * Two things about Strava's data need saying, because both fail silently.
 *
 * **Run cadence is one leg.** Strava reports a runner's cadence in revolutions
 * per minute — the unit it uses for a bike crank — which is half the steps per
 * minute every watch, coach and article means by the word. Passed through
 * unchanged, a normal runner arrives at 85 spm and the cadence cards read the
 * run as a walk. It is doubled here, once, at the boundary, and nothing
 * downstream needs to know.
 *
 * **The clock is elapsed, not moving.** The `time` stream keeps counting
 * through a pause, so a run with five minutes spent at a level crossing has a
 * five-minute hole in it. The pipeline handles that — it resamples onto a
 * uniform grid and detects stops — but only if the timestamps are honest about
 * the gap, which is why `time` is used exactly as given and never re-spaced.
 */

/** Sport types this reads. Anything else is refused rather than guessed at. */
const RUN_SPORTS = new Set(["Run", "TrailRun", "VirtualRun"]);

export function isRun(activity: Pick<StravaActivity, "sport_type" | "type">): boolean {
  return RUN_SPORTS.has(activity.sport_type ?? activity.type ?? "");
}

/** Whether there is any point offering this activity for import. */
export function importable(activity: StravaActivity): boolean {
  return isRun(activity) && !activity.manual;
}

export function adaptStrava(payload: StravaPayload): RawActivity {
  const { activity, streams, laps } = payload;

  if (payload.format !== STRAVA_PAYLOAD_FORMAT) {
    throw new ParseError("That is not a run this page saved from Strava.", "unsupported");
  }
  if (activity.manual) {
    throw new ParseError(
      "That activity was entered by hand on Strava, so it carries no recorded data to read.",
      "unsupported",
    );
  }
  if (!isRun(activity)) {
    throw new ParseError(
      `This reads runs, and Strava calls that activity a ${
        activity.sport_type ?? activity.type ?? "activity of unknown type"
      }.`,
      "unsupported",
    );
  }

  const time = streams.time?.data;
  if (!time || time.length === 0) {
    throw new ParseError(
      "Strava has no per-point data for that activity — uploads from some apps carry only a summary, and there is nothing in a summary to explain.",
      "unsupported",
    );
  }

  const startedAt = new Date(activity.start_date);
  if (Number.isNaN(startedAt.getTime())) {
    throw new ParseError("Strava gave a start time that is not a date.");
  }

  const warnings: string[] = [];
  if (!streams.heartrate) warnings.push("Strava has no heart rate for this run.");
  if (!streams.altitude) warnings.push("Strava has no elevation for this run.");
  if (!streams.distance) {
    warnings.push("Strava has no distance stream for this run; pace is read from speed alone.");
  }

  const at = <T>(stream: { data: T[] } | undefined, index: number): T | undefined => {
    const data = stream?.data;
    // The streams are meant to be the same length as `time`. A short one is
    // truncated rather than trusted to line up from the wrong end.
    return data && index < data.length ? data[index] : undefined;
  };

  const samples: RawSample[] = time.map((seconds, index) => {
    const latlng = at(streams.latlng, index);
    const cadence = at(streams.cadence, index);
    return {
      time: new Date(startedAt.getTime() + seconds * 1000),
      ...(latlng ? { lat: latlng[0], lon: latlng[1] } : {}),
      ...defined("elevationM", at(streams.altitude, index)),
      ...defined("distanceM", at(streams.distance, index)),
      ...defined("speedMps", at(streams.velocity_smooth, index)),
      ...defined("hrBpm", at(streams.heartrate, index)),
      // See the note above: Strava counts one leg.
      ...defined("cadenceSpm", cadence === undefined ? undefined : cadence * 2),
      ...defined("powerW", at(streams.watts, index)),
    };
  });

  return {
    source: "strava",
    ...(activity.name ? { name: activity.name } : {}),
    ...(activity.sport_type ?? activity.type
      ? { sport: activity.sport_type ?? activity.type }
      : {}),
    startedAt,
    samples,
    timerEvents: timerEvents(streams, time, startedAt),
    laps: toLaps(laps ?? [], time, startedAt),
    session: {
      ...defined("totalDistanceM", activity.distance),
      ...defined("totalElapsedS", activity.elapsed_time),
      ...defined("totalTimerS", activity.moving_time),
      ...defined("avgHr", activity.average_heartrate),
      ...defined("maxHr", activity.max_heartrate),
      // Doubled for the same reason as the stream, and from the same unit.
      ...defined(
        "avgCadenceSpm",
        activity.average_cadence === undefined ? undefined : activity.average_cadence * 2,
      ),
      // Strava reports an estimate for running power unless a meter was
      // attached. The pipeline treats running power as modelled either way, so
      // the figure is kept and the distinction is left to the cards that
      // already make it.
      ...defined("avgPowerW", activity.average_watts),
      ...defined("totalCalories", activity.calories),
      ...defined("totalAscentM", activity.total_elevation_gain),
    },
    warnings,
  };
}

/**
 * The `moving` stream, read as the pauses a device would have recorded.
 *
 * Strava marks each point moving or not, which is the same information a FIT
 * file carries as start and stop events — and the stops analysis corroborates
 * detected pauses against exactly those. Turning the run of booleans into its
 * edges hands that corroboration over for free, rather than making the detector
 * rediscover a wait the recording already knows about.
 */
function timerEvents(
  streams: StravaStreams,
  time: number[],
  startedAt: Date,
): RawTimerEvent[] {
  const moving = streams.moving?.data;
  if (!moving || moving.length === 0) return [];

  const events: RawTimerEvent[] = [];
  let previous = true;
  for (let index = 0; index < time.length && index < moving.length; index += 1) {
    const now = moving[index];
    if (now === previous) continue;
    events.push({
      time: new Date(startedAt.getTime() + time[index] * 1000),
      kind: now ? "start" : "stop",
    });
    previous = now;
  }
  return events;
}

/**
 * Laps, placed by where they begin in the streams.
 *
 * `start_index` indexes the streams rather than the wall clock, which is what
 * keeps a lap boundary on the sample it actually falls on when the recording
 * has gaps in it.
 */
function toLaps(laps: StravaLap[], time: number[], startedAt: Date): RawLap[] {
  return laps
    .filter((lap) => lap.start_index >= 0 && lap.start_index < time.length)
    .map((lap) => ({
      startTime: new Date(startedAt.getTime() + time[lap.start_index] * 1000),
      ...defined("totalTimerS", lap.moving_time),
      ...defined("totalDistanceM", lap.distance),
    }));
}

/**
 * Includes a key only when there is a value for it.
 *
 * The model's rule is that a missing metric is `undefined` and never zero, and
 * Strava's absent fields do arrive as `undefined` — but spreading
 * `{ hrBpm: undefined }` still creates the key, which is enough to make a
 * coverage count treat an absent heart rate as a recorded one.
 */
function defined<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ||
    value === null ||
    (typeof value === "number" && !Number.isFinite(value))
    ? {}
    : ({ [key]: value } as Record<K, V>);
}
