import { describe, expect, it } from "vitest";
import { adaptStrava, importable } from "./adapt";
import { readStravaPayload, stravaBlob, stravaFileName } from "./payload";
import { STRAVA_PAYLOAD_FORMAT, type StravaPayload } from "./types";
import { detectFormat, parseFile, ParseError } from "../index";

/**
 * The boundary between Strava's arrays and the model.
 *
 * Two of these are the reason this file exists rather than being a courtesy:
 * the cadence unit and the elapsed clock are both silent when they are wrong.
 * A run with the cadence halved still renders — it renders as a walk.
 */

function payload(overrides: Partial<StravaPayload> = {}): StravaPayload {
  return {
    format: STRAVA_PAYLOAD_FORMAT,
    activity: {
      id: 42,
      name: "Lunch Run",
      sport_type: "Run",
      start_date: "2026-08-30T09:00:00Z",
      distance: 3000,
      moving_time: 900,
      elapsed_time: 960,
      average_cadence: 87,
      average_heartrate: 152,
      ...overrides.activity,
    },
    streams: {
      time: { data: [0, 1, 2, 3] },
      distance: { data: [0, 3, 6, 9] },
      latlng: { data: [[51.5, -0.1], [51.5001, -0.1], [51.5002, -0.1], [51.5003, -0.1]] },
      altitude: { data: [10, 10.2, 10.4, 10.6] },
      velocity_smooth: { data: [3, 3.1, 3.2, 3.1] },
      heartrate: { data: [140, 145, 150, 152] },
      cadence: { data: [86, 87, 88, 87] },
      moving: { data: [true, true, false, true] },
      ...overrides.streams,
    },
    laps: overrides.laps ?? [],
  };
}

describe("adaptStrava", () => {
  it("doubles cadence, because Strava counts one leg", () => {
    const raw = adaptStrava(payload());
    expect(raw.samples.map((sample) => sample.cadenceSpm)).toEqual([172, 174, 176, 174]);
    expect(raw.session?.avgCadenceSpm).toBe(174);
  });

  it("leaves cadence absent rather than zero when Strava has none", () => {
    const raw = adaptStrava(
      payload({
        streams: { cadence: undefined },
        activity: { average_cadence: undefined } as never,
      }),
    );
    expect(raw.samples.every((sample) => !("cadenceSpm" in sample))).toBe(true);
    expect(raw.session?.avgCadenceSpm).toBeUndefined();
  });

  it("keeps the elapsed clock, so a pause stays a hole in the run", () => {
    const raw = adaptStrava(
      payload({ streams: { time: { data: [0, 1, 302, 303] } } }),
    );
    const gap =
      (raw.samples[2].time.getTime() - raw.samples[1].time.getTime()) / 1000;
    expect(gap).toBe(301);
  });

  it("turns the moving stream into the pauses a watch would have recorded", () => {
    const raw = adaptStrava(payload());
    expect(raw.timerEvents.map((event) => event.kind)).toEqual(["stop", "start"]);
    expect(raw.timerEvents[0].time.toISOString()).toBe("2026-08-30T09:00:02.000Z");
  });

  it("places laps on the sample their start index falls on", () => {
    const raw = adaptStrava(
      payload({
        laps: [
          { id: 1, lap_index: 1, distance: 1000, moving_time: 300, elapsed_time: 300, start_index: 0, end_index: 1 },
          { id: 2, lap_index: 2, distance: 1000, moving_time: 300, elapsed_time: 300, start_index: 2, end_index: 3 },
          // Past the end of the streams: Strava does return these, and a lap
          // that indexes nothing would otherwise become a boundary at the
          // start of the run.
          { id: 3, lap_index: 3, distance: 0, moving_time: 0, elapsed_time: 0, start_index: 99, end_index: 99 },
        ],
      }),
    );
    expect(raw.laps).toHaveLength(2);
    expect(raw.laps[1].startTime.toISOString()).toBe("2026-08-30T09:00:02.000Z");
  });

  it("names Strava as the source", () => {
    expect(adaptStrava(payload()).source).toBe("strava");
  });

  it("says what is missing rather than inventing it", () => {
    const raw = adaptStrava(payload({ streams: { heartrate: undefined } }));
    expect(raw.warnings.join(" ")).toContain("heart rate");
    expect(raw.samples.every((sample) => sample.hrBpm === undefined)).toBe(true);
  });

  it("refuses a ride", () => {
    expect(() => adaptStrava(payload({ activity: { sport_type: "Ride" } as never })))
      .toThrow(ParseError);
  });

  it("refuses an activity typed in by hand", () => {
    expect(() => adaptStrava(payload({ activity: { manual: true } as never })))
      .toThrow(/entered by hand/);
  });

  it("refuses an activity with no per-point data", () => {
    expect(() => adaptStrava(payload({ streams: { time: undefined } })))
      .toThrow(/no per-point data/);
  });

  it("truncates a stream that is shorter than the clock rather than misaligning it", () => {
    const raw = adaptStrava(payload({ streams: { heartrate: { data: [140, 145] } } }));
    expect(raw.samples.map((sample) => sample.hrBpm)).toEqual([140, 145, undefined, undefined]);
  });
});

describe("importable", () => {
  it("accepts the three kinds of run and nothing else", () => {
    const of = (sport_type: string, manual = false) =>
      importable({ ...payload().activity, sport_type, manual });
    expect(of("Run")).toBe(true);
    expect(of("TrailRun")).toBe(true);
    expect(of("VirtualRun")).toBe(true);
    expect(of("Ride")).toBe(false);
    expect(of("Walk")).toBe(false);
    expect(of("Run", true)).toBe(false);
  });
});

describe("the stored form", () => {
  it("is the same bytes every time, so a re-import is recognised", async () => {
    const first = await stravaBlob(payload()).text();
    const second = await stravaBlob(payload()).text();
    expect(first).toBe(second);
  });

  it("is recognised by content, and read back through the ordinary parse path", async () => {
    const blob = stravaBlob(payload());
    const buffer = await blob.arrayBuffer();
    expect(detectFormat(buffer)).toBe("strava");

    const raw = await parseFile(blob, stravaFileName(42));
    expect(raw.source).toBe("strava");
    expect(raw.name).toBe("Lunch Run");
    expect(raw.samples).toHaveLength(4);
  });

  it("refuses JSON that is not one of ours", () => {
    expect(() => readStravaPayload('{"format":"something else"}')).toThrow(ParseError);
    expect(() => readStravaPayload("not json at all")).toThrow(ParseError);
  });
});
