import { create } from "zustand";
import type { StravaActivity } from "@/parsers/strava/types";
import { importable } from "@/parsers/strava/adapt";
import { fetchRun, listActivities, PAGE_SIZE } from "@/connect/api";
import { connectAvailable } from "@/connect/config";
import {
  beginSignIn,
  ConnectError,
  consumeRedirect,
  readSession,
  signOut,
} from "@/connect/session";
import { useActivityStore } from "./activityStore";

/**
 * The Strava connection, as the interface sees it.
 *
 * Separate from the activity store because the two answer different questions.
 * That one holds the single run being read; this one holds a list of runs that
 * could be read, none of which has been downloaded yet — a page of the list is
 * names and distances, and the several megabytes of per-point data behind each
 * one is fetched only for the one somebody picks.
 *
 * Nothing here can stop the page working. A build with no sign-in service
 * configured settles on "off" and the interface offers no Strava at all; every
 * other failure lands in `error` beside a list that is still there.
 */

export type StravaStatus =
  /** This build has no sign-in service, so there is no feature to offer. */
  | "off"
  /** Nobody connected. */
  | "disconnected"
  /** A token is held; the list may or may not have arrived yet. */
  | "connected";

interface StravaState {
  status: StravaStatus;
  athleteName: string | null;
  /** Newest first, as Strava returns them. Rides and walks included. */
  activities: StravaActivity[];
  /** Which page of the list has been fetched. */
  page: number;
  /** Whether asking for another page is worth doing. */
  hasMore: boolean;
  loading: boolean;
  /** The activity currently being downloaded, if any. */
  openingId: number | null;
  error: string | null;

  /**
   * Reads the connection this browser already has, and picks up the answer when
   * this load is the return from Strava's consent screen.
   */
  init: () => Promise<void>;
  connect: () => void;
  disconnect: () => Promise<void>;
  loadMore: () => Promise<void>;
  /** Downloads one run and opens it. */
  open: (id: number) => Promise<void>;
  dismissError: () => void;
}

export const useStravaStore = create<StravaState>((set, get) => ({
  status: connectAvailable() ? "disconnected" : "off",
  athleteName: null,
  activities: [],
  page: 0,
  hasMore: true,
  loading: false,
  openingId: null,
  error: null,

  init: async () => {
    if (!connectAvailable()) return;

    // The return from Strava, if that is what this load is. Reading it first
    // means the tokens are stored before anything asks whether there are any.
    const returned = consumeRedirect();
    if (returned?.error) set({ error: returned.error });

    const session = returned?.session ?? readSession();
    if (!session) {
      set({ status: "disconnected", athleteName: null });
      return;
    }

    set({
      status: "connected",
      athleteName: session.athleteName ?? null,
    });

    // Somebody who has just come back from the consent screen came back to see
    // their runs, and somebody returning to the page with a connection already
    // made is in the same position. Either way the list is what they want.
    if (get().activities.length === 0) await get().loadMore();
  },

  connect: () => {
    try {
      set({ error: null });
      beginSignIn();
    } catch (error) {
      set({ error: messageFor(error) });
    }
  },

  disconnect: async () => {
    set({
      status: "disconnected",
      athleteName: null,
      activities: [],
      page: 0,
      hasMore: true,
      error: null,
    });
    await signOut();
  },

  loadMore: async () => {
    if (get().loading || !get().hasMore) return;
    set({ loading: true, error: null });

    const next = get().page + 1;
    try {
      const page = await listActivities(next);
      set((state) => ({
        activities: [...state.activities, ...page],
        page: next,
        // A short page is the last page. Strava does not report a total, so
        // this is the only signal there is, and asking once more for nothing is
        // the cost of getting it wrong.
        hasMore: page.length === PAGE_SIZE,
        loading: false,
      }));
    } catch (error) {
      set({ loading: false, ...failure(error) });
    }
  },

  open: async (id) => {
    if (get().openingId !== null) return;
    set({ openingId: id, error: null });
    try {
      const payload = await fetchRun(id);
      await useActivityStore.getState().loadStravaRun(payload);
      set({ openingId: null });
    } catch (error) {
      set({ openingId: null, ...failure(error) });
    }
  },

  dismissError: () => set({ error: null }),
}));

/**
 * What a failed call does to the connection.
 *
 * A revoked or expired grant is not an error to retry — there is nothing to
 * retry with — so the connection is dropped and the interface goes back to
 * offering the button. Everything else leaves the connection as it was.
 */
function failure(error: unknown): Partial<StravaState> {
  const message = messageFor(error);
  if (error instanceof ConnectError && error.reconnect) {
    return {
      status: "disconnected",
      athleteName: null,
      activities: [],
      page: 0,
      hasMore: true,
      error: message,
    };
  }
  return { error: message };
}

function messageFor(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "Something went wrong talking to Strava.";
}

/** Runs, as opposed to everything else Strava will hand back. */
export function runsOnly(activities: StravaActivity[]): StravaActivity[] {
  return activities.filter(importable);
}
