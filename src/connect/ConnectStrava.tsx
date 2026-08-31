import { useEffect, useMemo } from "react";
import { useStravaStore } from "@/state/stravaStore";
import { useLibraryStore } from "@/state/libraryStore";
import { useActivityStore } from "@/state/activityStore";
import { stravaFileName } from "@/parsers/strava/payload";
import { importable } from "@/parsers/strava/adapt";
import { formatDistance, formatDuration } from "@/lib/format";
import { STRAVA_SETTINGS_URL } from "./config";
import styles from "./ConnectStrava.module.css";

/**
 * Bringing a run in from Strava, instead of finding the file for it.
 *
 * The file is the hard step on the way in. Everything else about this page is
 * arranged around making it easy — drop anywhere, paste, the export guide
 * further down — but the honest answer is that most people do not know where
 * their watch keeps a FIT file and are not going to go and find out. Somebody
 * whose runs are already on Strava can skip the whole problem.
 *
 * It sits *under* the drop box rather than beside it, at the weight of the demo
 * button, and that is deliberate. A run read from a file needed nobody's
 * permission and left no trace anywhere; connecting an account is a bigger
 * thing to ask, and it should not be the first thing this page asks for.
 *
 * Two promises are made here in small print, and both are kept by the code
 * rather than by the copy:
 *
 *   - **It only reads.** The permission asked for is `activity:read_all` and
 *     nothing else, and no code in the page calls a writing endpoint. The claim
 *     is worded as what this does rather than as what it could not do, because
 *     the sign-in goes through the same Strava application as the command line
 *     tool in `strava/`, and permission on Strava is granted per application —
 *     see the note on SCOPE in `connect/worker.ts`.
 *   - **Nothing passes through a server.** Strava allows a browser to call it
 *     directly, so the run comes from strava.com to this tab. The one request
 *     that goes elsewhere carries an authorisation code, never a run.
 */

export function ConnectStrava() {
  const status = useStravaStore((state) => state.status);
  const athleteName = useStravaStore((state) => state.athleteName);
  const activities = useStravaStore((state) => state.activities);
  const loading = useStravaStore((state) => state.loading);
  const hasMore = useStravaStore((state) => state.hasMore);
  const openingId = useStravaStore((state) => state.openingId);
  const error = useStravaStore((state) => state.error);
  const init = useStravaStore((state) => state.init);
  const connect = useStravaStore((state) => state.connect);
  const disconnect = useStravaStore((state) => state.disconnect);
  const loadMore = useStravaStore((state) => state.loadMore);
  const open = useStravaStore((state) => state.open);

  const busy = useActivityStore((state) => state.status) === "loading";

  // Picks up a connection this browser already had, and catches the return
  // from Strava's consent screen. Does nothing at all on a build with no
  // sign-in service configured.
  useEffect(() => {
    void init();
  }, [init]);

  // Which of these are already kept here, so a second import can be offered as
  // "open" rather than as the same button that fetched it the first time.
  const kept = useLibraryStore((state) => state.entries);
  const keptByFile = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of kept) map.set(entry.fileName, entry.id);
    return map;
  }, [kept]);
  const openFromLibrary = useActivityStore((state) => state.openFromLibrary);

  // Rides, swims and hand-typed entries are dropped rather than shown greyed
  // out: a list of things that cannot be pressed is a list of small
  // disappointments, and nobody came here to import their commute by bike.
  const runs = useMemo(() => activities.filter(importable), [activities]);

  if (status === "off") return null;

  if (status === "disconnected") {
    return (
      <div className={styles.offer}>
        <button type="button" className={styles.connect} onClick={connect} disabled={busy}>
          <StravaMark className={styles.connectMark} />
          Connect with Strava
        </button>
        <p className={styles.note}>
          Asks only to read your activities so you can pick one — it never
          posts, edits or deletes. Your runs go straight from Strava to this
          browser.
        </p>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className={styles.panel}>
      <div className={styles.panelHead}>
        <h2 className={styles.panelTitle}>
          {athleteName ? `${athleteName}'s Strava runs` : "Your Strava runs"}
        </h2>
        <button type="button" className={styles.disconnect} onClick={() => void disconnect()}>
          Disconnect
        </button>
      </div>

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}

      {runs.length === 0 && !loading && !error && (
        <p className={styles.empty}>
          Strava has no runs on this account yet — or the most recent activities
          are all rides and walks. Try loading more.
        </p>
      )}

      <ul className={styles.runs}>
        {runs.map((activity) => {
          const keptId = keptByFile.get(stravaFileName(activity.id));
          const opening = openingId === activity.id;
          return (
            <li key={activity.id}>
              <button
                type="button"
                className={styles.run}
                disabled={openingId !== null || busy}
                onClick={() =>
                  keptId ? void openFromLibrary(keptId) : void open(activity.id)
                }
              >
                <span className={styles.runName}>{activity.name}</span>
                <span className={styles.runFacts}>
                  <span>{dateOf(activity)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatDistance(activity.distance)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatDuration(activity.moving_time)}</span>
                </span>
                <span className={styles.runAction}>
                  {opening ? "Reading…" : keptId ? "Kept — open" : "Read this run"}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      <div className={styles.panelFoot}>
        {hasMore && (
          <button
            type="button"
            className={styles.more}
            onClick={() => void loadMore()}
            disabled={loading || openingId !== null}
          >
            {loading ? "Loading…" : "Load more"}
          </button>
        )}

        {/* Strava's terms require the attribution wherever their data is shown,
            and it is fair besides: this page did not record any of it. The
            second sentence is the one a reader actually needs — where to go to
            take the permission back, which is Strava's own settings and not a
            page this project controls. */}
        <p className={styles.attribution}>
          Powered by Strava.{" "}
          <a href={STRAVA_SETTINGS_URL} target="_blank" rel="noreferrer noopener">
            Review or revoke access
          </a>{" "}
          any time.
        </p>
      </div>
    </div>
  );
}

/** The day it was run, in the runner's own timezone where Strava gave one. */
function dateOf(activity: { start_date: string; start_date_local?: string }): string {
  const raw = activity.start_date_local ?? activity.start_date;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    // `start_date_local` is the local wall clock expressed as if it were UTC,
    // which is Strava's convention. Reading it back in UTC is what turns it
    // into the date the runner would say they ran on, rather than the date it
    // was where the browser happens to be now.
    ...(activity.start_date_local ? { timeZone: "UTC" } : {}),
  });
}

/**
 * Strava's chevron mark, drawn.
 *
 * The official "Connect with Strava" artwork from their brand kit is what
 * should be here before this goes anywhere public — it is a condition of using
 * the API — and it is a file rather than a path. This stands in for it, at the
 * right colour and the right words, so the flow can be built and tested.
 */
function StravaMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M9.9 2 4.2 13.3h3.4L9.9 8.6l2.3 4.7h3.4L9.9 2Zm4.6 11.3-1.7 3.4-1.8-3.4H8.5L12.8 22l4.3-8.7h-2.6Z"
      />
    </svg>
  );
}
