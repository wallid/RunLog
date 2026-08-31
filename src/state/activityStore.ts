import { create } from "zustand";
import type { RawActivity } from "@/parsers/types";
import type { DerivedActivity } from "@/model/activity";
import { buildActivity } from "@/model/pipeline";
import { parseFile } from "@/parsers";
import { ArchiveError, readArchive, type ArchiveEntry } from "@/upload/archive";
import { useSelectionStore } from "./selectionStore";
import { useSettingsStore } from "./settingsStore";
import { useLibraryStore } from "./libraryStore";
import { getRunBlob } from "@/library/db";
import { fetchRunWeather } from "@/weather/openMeteo";
import { stravaBlob, stravaFileName } from "@/parsers/strava/payload";
import type { StravaPayload } from "@/parsers/strava/types";
import { importKey } from "@/share/crypto";
import { fetchSharedRun, SharedRunError } from "@/share/transport";
import type { ShareChoices } from "@/share/document";

/**
 * The run currently being read.
 *
 * The raw parse is kept alongside the derived model so changing the maximum
 * heart rate can rebuild zones without asking the reader to upload again.
 */

export type LoadStatus = "idle" | "loading" | "choosing" | "ready" | "error";

/**
 * What is known about a run that arrived by link rather than by file.
 *
 * Present only for those. Everything reading it is doing one of two things:
 * telling the reader whose run this is and what was left out of it, or
 * declining to treat it as the reader's own — a shared run is not filed in the
 * library, because the library is for runs somebody chose to keep.
 */
export interface SharedContext {
  id: string;
  /** What the sharer chose to include. The banner reports it verbatim. */
  choices: ShareChoices;
  /** The sharer's maximum heart rate, when they had one set. */
  maxHr?: number;
}

interface ActivityState {
  status: LoadStatus;
  raw: RawActivity | null;
  activity: DerivedActivity | null;
  error: string | null;
  fileName: string | null;
  /** Set when this run came from a share link; null for every other path. */
  shared: SharedContext | null;
  /**
   * The runs found inside an export archive, when it held more than one.
   *
   * Present only while the reader is picking; choosing one or starting over
   * clears it. Entries are lazy, so listing a Health export with four hundred
   * routes in it has not decompressed any of them.
   */
  choices: ArchiveEntry[] | null;

  loadFile: (file: File) => Promise<void>;
  /** Opens one run out of the archive currently being chosen from. */
  chooseEntry: (path: string) => Promise<void>;
  loadDemo: () => Promise<void>;
  /**
   * Opens a run pulled from Strava.
   *
   * The responses are wrapped as the file this run will be kept as and then
   * handed to the same path an upload takes, so an imported run is parsed,
   * modelled and filed exactly like one off a watch — see
   * `parsers/strava/payload`.
   */
  loadStravaRun: (payload: StravaPayload) => Promise<void>;
  /** Reads a run back out of the library. */
  openFromLibrary: (id: string) => Promise<void>;
  /**
   * Opens a run somebody shared. `encodedKey` comes from the link's fragment
   * and is the only thing that can decrypt it; the server has neither.
   */
  openShared: (id: string, encodedKey: string) => Promise<void>;
  /** Recomputes the model against a new maximum heart rate. */
  rebuild: (maxHr: number | undefined) => void;
  /**
   * Looks up the conditions near this run, when the runner has asked for it.
   *
   * Separate from loading so it can be triggered by switching the setting on
   * for a run already on screen, and so a failed or refused lookup never has
   * any bearing on whether the run itself renders.
   */
  loadWeather: () => Promise<void>;
  reset: () => void;
}

const DEMO_URL = `${import.meta.env.BASE_URL}demo/Lunch_Run.fit`;

async function fetchDemo(): Promise<Blob> {
  const response = await fetch(DEMO_URL);
  if (!response.ok) throw new Error("The demo run could not be downloaded.");
  return response.blob();
}

export const useActivityStore = create<ActivityState>((set, get) => ({
  status: "idle",
  raw: null,
  activity: null,
  error: null,
  fileName: null,
  shared: null,
  choices: null,

  /**
   * Takes whatever the reader handed over.
   *
   * An export from Apple Health or Strava arrives as a zip rather than an
   * activity, so the container is opened first and the runs inside it are
   * offered. One run inside means there is nothing to ask about.
   */
  loadFile: async (file) => {
    set({ status: "loading", error: null, fileName: file.name, choices: null });
    useSelectionStore.getState().clearAll();
    try {
      const entries = await readArchive(file, file.name);

      if (entries) {
        if (entries.length === 0) {
          throw new ArchiveError(
            "There are no FIT or GPX activities in that archive. An Apple Health export keeps them in workout-routes; a Strava export keeps them in activities.",
          );
        }
        if (entries.length > 1) {
          set({ status: "choosing", choices: entries });
          return;
        }
        await ingest(set, entries[0].name, () => entries[0].read());
        return;
      }

      await ingest(set, file.name, async () => file);
    } catch (error) {
      set({ status: "error", raw: null, activity: null, choices: null, error: messageFor(error) });
    }
  },

  chooseEntry: async (path) => {
    const entry = get().choices?.find((candidate) => candidate.path === path);
    if (!entry) return;
    set({ status: "loading", error: null, fileName: entry.name });
    try {
      await ingest(set, entry.name, () => entry.read());
    } catch (error) {
      // The list is kept: a route the parser could not read is a reason to try
      // another one, not a reason to go back to the file picker.
      set({ status: "choosing", raw: null, activity: null, error: messageFor(error) });
    }
  },

  loadDemo: async () => {
    set({ status: "loading", error: null, fileName: "Lunch Run (demo)", choices: null });
    useSelectionStore.getState().clearAll();
    try {
      // The demo goes through the same path as an upload, so it exercises the
      // real parser rather than a pre-baked result. It is not kept: the library
      // is for the reader's own runs, and a demo that quietly filed itself
      // alongside them would be the page putting something there unasked.
      await ingest(set, "Lunch_Run.fit", fetchDemo, {
        defaultName: "Lunch Run",
        persist: false,
      });
    } catch (error) {
      set({ status: "error", raw: null, activity: null, error: messageFor(error) });
    }
  },

  /**
   * Opens a run pulled from Strava.
   *
   * It is kept, like an upload and unlike the demo: the runner asked for this
   * particular run of their own, and having to go back to Strava for it every
   * visit would make the library useless to exactly the people the import was
   * built for. Re-importing the same run is recognised as a duplicate, because
   * the bytes it is stored as are the same both times.
   */
  loadStravaRun: async (payload) => {
    const name = payload.activity.name || "Strava run";
    set({ status: "loading", error: null, fileName: name, choices: null });
    useSelectionStore.getState().clearAll();
    try {
      await ingest(
        set,
        stravaFileName(payload.activity.id),
        async () => stravaBlob(payload),
        { defaultName: name },
      );
    } catch (error) {
      set({ status: "error", raw: null, activity: null, choices: null, error: messageFor(error) });
    }
  },

  /**
   * Reopens a run already in the library.
   *
   * The failure case is the interesting one. If a run is already on screen,
   * a switch that cannot be completed leaves it there and says so — dropping
   * the reader back to an empty page because the run they asked for next has
   * gone would cost them the one they still had.
   */
  openFromLibrary: async (id) => {
    const hadRun = get().activity !== null;
    useSelectionStore.getState().clearAll();
    set({ error: null });
    if (!hadRun) set({ status: "loading", choices: null });

    try {
      const blob = await getRunBlob(id);
      if (!blob) throw new Error("That run is no longer stored in this browser.");
      const entry = useLibraryStore.getState().entries.find((run) => run.id === id);
      const name = entry?.fileName ?? "run.fit";

      set({ fileName: name });
      await ingest(set, name, async () => blob, { persist: false });
      useLibraryStore.getState().markOpened(id);
    } catch (error) {
      if (hadRun) {
        // The run on screen is untouched; only the attempt to replace it failed.
        set({ error: messageFor(error) });
        return;
      }
      set({ status: "error", raw: null, activity: null, error: messageFor(error) });
    }
  },

  /**
   * Opens a run somebody sent a link to.
   *
   * The run is decrypted here and never persisted: it is not this reader's run,
   * so it is not filed in their library and it is gone when the tab closes.
   * Reopening it means following the link again, which is the correct amount of
   * ceremony for somebody else's data.
   *
   * Zones are built from the sharer's maximum heart rate rather than the
   * reader's, because a zone is a fact about the person who ran it. The
   * reader's own figure still wins if they have set one — see `rebuild` — and
   * the banner says which is in use.
   */
  openShared: async (id, encodedKey) => {
    set({ status: "loading", error: null, fileName: null, choices: null, shared: null });
    useSelectionStore.getState().clearAll();

    try {
      const key = await importKey(encodedKey);
      const { raw, annotations, weather, maxHr, choices } = await fetchSharedRun(id, key);

      const activity = buildActivity(raw, { maxHr: currentMaxHr() ?? maxHr });
      set({
        status: "ready",
        raw,
        activity: {
          ...activity,
          ...(weather ? { weather } : {}),
          ...(annotations.length > 0 ? { annotations } : {}),
        },
        error: null,
        choices: null,
        shared: { id, choices, ...(maxHr !== undefined ? { maxHr } : {}) },
      });
    } catch (error) {
      set({
        status: "error",
        raw: null,
        activity: null,
        shared: null,
        error:
          error instanceof SharedRunError
            ? error.message
            : "That shared run could not be opened.",
      });
    }
  },

  rebuild: (maxHr) => {
    const { raw, activity, shared } = get();
    if (!raw) return;
    // Weather and the reader's own annotations survive a rebuild: both belong
    // to the run, not to the zone boundaries being recomputed, and
    // re-requesting the weather would mean another needless disclosure.
    //
    // On a shared run the sharer's figure stands in where the reader has not
    // set one of their own, so opening somebody's link does not silently
    // redraw their zones against an estimate from this reader's settings.
    const rebuilt = buildActivity(raw, { maxHr: maxHr ?? shared?.maxHr });
    set({
      activity: {
        ...rebuilt,
        weather: activity?.weather,
        annotations: activity?.annotations,
      },
    });
  },

  loadWeather: async () => {
    const { activity } = get();
    if (!activity || activity.weather) return;
    if (!useSettingsStore.getState().weatherLookup) return;

    // The first fix of the run is what gets rounded and sent. A run with no
    // GPS has nothing to ask about.
    const fix = activity.samples.find(
      (sample) => sample.lat !== undefined && sample.lon !== undefined,
    );
    if (!fix?.lat || !fix.lon) return;

    const start = activity.startedAt;
    const end = new Date(start.getTime() + activity.elapsedS * 1000);
    const weather = await fetchRunWeather(fix.lat, fix.lon, start, end);
    if (!weather) return;

    // The run may have been replaced while the request was in flight.
    const current = get().activity;
    if (!current || current.id !== activity.id) return;
    set({ activity: { ...current, weather } });
  },

  reset: () => {
    useSelectionStore.getState().clearAll();
    set({
      status: "idle",
      raw: null,
      activity: null,
      error: null,
      fileName: null,
      shared: null,
      choices: null,
    });
  },
}));

interface IngestOptions {
  /** Used when the file itself carries no name. */
  defaultName?: string;
  /**
   * Whether to keep this run in the library. False for the demo, which is not
   * the reader's own run, and for a run being reopened out of the library,
   * which is already in it.
   */
  persist?: boolean;
}

/**
 * The one path from bytes to a run on screen.
 *
 * An upload, an entry chosen out of an archive, a run reopened from the library
 * and the demo all go through it, so none of them can drift into exercising a
 * different parser or a different set of settings than the others.
 */
async function ingest(
  set: (partial: Partial<ActivityState>) => void,
  name: string,
  open: () => Promise<Blob>,
  options: IngestOptions = {},
): Promise<void> {
  const blob = await open();
  const parsed = await parseFile(blob, name);
  const raw = options.defaultName ? { ...parsed, name: parsed.name ?? options.defaultName } : parsed;
  const activity = buildActivity(raw, { maxHr: currentMaxHr() });
  set({ status: "ready", raw, activity, error: null, choices: null, shared: null });

  // Deliberately not awaited. Whether a run can be filed away has no bearing on
  // whether it can be read, and making the reader wait on a write to find out
  // would be paying for the library with the thing it was meant to speed up.
  if (options.persist !== false) {
    void useLibraryStore.getState().addOpened(blob, name, raw);
  }
}

function currentMaxHr(): number | undefined {
  return useSettingsStore.getState().maxHr;
}

function messageFor(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "Something went wrong while reading this file.";
}
