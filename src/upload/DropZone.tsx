import { useEffect, useRef } from "react";
import { useActivityStore } from "@/state/activityStore";
import { useLibraryStore } from "@/state/libraryStore";
import { itemForFile } from "@/library/import";
import { RunList } from "@/library/RunList";
import { BrandMark } from "@/shell/BrandMark";
import { ThemeToggle } from "@/shell/ThemeToggle";
import { ConnectStrava } from "@/connect/ConnectStrava";
import { SourceGuide } from "./SourceGuide";
import { ArchivePicker } from "./ArchivePicker";
import { Benefits } from "./Benefits";
import { ShareFeature } from "./ShareFeature";
import { SocialProof } from "./SocialProof";
import { useVisitCount } from "./useVisitCount";
import { useWindowDrop } from "./useWindowDrop";
import { DISCLAIMER } from "@/disclaimer";
import { SUPPORT_URL } from "@/support";
import { REPO_URL, STARS, formatStars, starsWorthShowing } from "@/repo";
import styles from "./DropZone.module.css";

/**
 * The way in.
 *
 * A centred column that scrolls, in the shape llama.app uses: a thin rule of a
 * header, then a hero that is nothing but the claim and the one thing to do
 * about it, then alternating sections that each make one point and show it.
 *
 * The hero holds a single action. Everything that used to stand beside it —
 * the three value claims, the export guide — now sits below as its own
 * section, because the layout this follows spends its top screen on one
 * sentence and one control rather than on three columns of peers. The claims
 * lost nothing in the move: each is now a section wide enough to show the
 * thing it claims, which the old bulleted list could only assert.
 *
 * Handing the file over is deliberately hard to get wrong — a drop anywhere on
 * the window counts, so does a paste, so does clicking the box — because the
 * step before it is already the awkward one, and the source guide below is
 * there for exactly that reason.
 *
 * Anyone with no file at all takes the demo button under the box. Most first
 * visits are exactly that: someone who has heard what this does and has not
 * gone to fetch an export to find out whether it is true. So the demo is a
 * control rather than the line of small print it used to be, and it says what
 * the run is — a real 3 km with heart rate, cadence and power — because "a
 * demo" promises nothing a reader would cross a room for.
 *
 * The file is read locally and never uploaded anywhere, which is worth saying
 * plainly on the screen where a runner hands over their data — it is the last
 * section for that reason. Nothing about a run leaves at all unless the reader
 * switches on the weather lookup, and that sends a rounded coordinate.
 *
 * The Strava button under the demo is the one route in that involves anybody
 * else, and it is placed and worded accordingly: below the two that do not,
 * with what it can and cannot do in the line beneath it. It asks for permission
 * to read and nothing more, and the runs themselves come from Strava to this
 * browser rather than through a server — see `src/connect/`.
 */

export function DropZone() {
  const inputRef = useRef<HTMLInputElement>(null);

  const status = useActivityStore((state) => state.status);
  const error = useActivityStore((state) => state.error);
  const choices = useActivityStore((state) => state.choices);
  const loadFile = useActivityStore((state) => state.loadFile);
  const loadDemo = useActivityStore((state) => state.loadDemo);
  const openFromLibrary = useActivityStore((state) => state.openFromLibrary);

  const libraryStatus = useLibraryStore((state) => state.status);
  const kept = useLibraryStore((state) => state.entries);
  const importing = useLibraryStore((state) => state.importing);
  const importAll = useLibraryStore((state) => state.importAll);

  const busy = status === "loading";
  const choosing = status === "choosing" && choices !== null;
  // Nothing kept, or nowhere to keep it, and this is the screen it always was.
  const hasLibrary = libraryStatus === "ready" && kept.length > 0;

  /**
   * One file is a run to read; several are a collection to keep.
   *
   * Opening the first of a dozen dropped files and discarding the rest is the
   * behaviour this replaces, and it was never what the drop meant.
   */
  const handleFiles = (files: FileList | null | undefined) => {
    if (!files || files.length === 0 || busy || importing) return;
    if (files.length === 1) {
      void loadFile(files[0]);
      return;
    }
    void importAll(Array.from(files).map(itemForFile));
  };

  const dragging = useWindowDrop(handleFiles);
  usePastedFile(handleFiles);

  return (
    <div className={styles.screen} data-dragging={dragging}>
      {/* A rule of a header: the mark, two places to go, and what this is.
          Nothing on the left is the way in — that is the hero's job, and a
          second call to action there would only compete with it. The coffee
          link is on the trailing edge for the same reason: it is the one thing
          up here that leaves the page, so it sits as far from the drop box as
          the bar allows, next to the line it qualifies. */}
      <header className={styles.bar}>
        <nav className={styles.nav}>
          <span className={styles.wordmark}>
            <BrandMark className={styles.mark} />
            Run Log
          </span>
          <span className={styles.navRule} aria-hidden="true" />
          <a className={styles.navLink} href="#what-you-get">
            What you get
          </a>
          <a className={styles.navLink} href="#sources">
            Your watch
          </a>
          <a className={styles.navLink} href="#sharing">
            Sharing
          </a>
        </nav>
        <div className={styles.barEnd}>
          <span className={styles.barNote}>Open source · runs in your browser</span>

          {/* Light or dark, on the first screen rather than only inside a run's
              settings — a reader who finds the page uncomfortable to look at
              should not have to upload a file to fix that. Icons alone up here;
              the same control carries its labels in the settings panel. */}
          <ThemeToggle variant="compact" />

          {/* How many browsers have opened this, where someone who has just
              arrived can see it — a badge shaped like the star count beside
              it, because both are the same kind of thing: a number that says
              other people came first. It is a link down to the proof strip on
              purpose. The figure alone claims more than it can support, and
              the sentence that says what it is and is not lives at the foot of
              the page; putting the number up here is only fair if that
              sentence is one click away. Absent, not zero, until it arrives —
              see stats.ts. */}
          <VisitBadge />

          {/* The line to the left claims this is open source; this is the
              claim's receipt, so it sits next to it. The count rides along only
              once there is enough of it to be worth reading — see repo.ts. */}
          <a
            className={styles.repoLink}
            href={REPO_URL}
            target="_blank"
            rel="noreferrer noopener"
          >
            <span className={styles.repoLabel}>GitHub</span>
            {starsWorthShowing(STARS) && (
              <span className={styles.stars}>
                <StarIcon />
                {formatStars(STARS)}
              </span>
            )}
          </a>

          {/* The words go on a narrow screen and the cup stays, because the
              two in-page links beside it have nowhere else to be. The label is
              on the anchor rather than in the text, so what is announced does
              not change with the viewport. */}
          <a
            className={styles.barSupport}
            href={SUPPORT_URL}
            target="_blank"
            rel="noreferrer noopener"
            aria-label="Buy me a coffee"
          >
            <span className={styles.barSupportText}>Buy me a coffee</span>
            <span aria-hidden="true">☕</span>
          </a>
        </div>
      </header>

      <main className={styles.page}>
        {/*
          One claim, one sentence under it, one control. The old hero put three
          columns on this screen and sized itself never to scroll; this one is
          the top of a page that is meant to be read downwards, so it is allowed
          to breathe and the rest is allowed to hang below it.
        */}
        <section className={styles.hero}>
          <div className={styles.heroText}>
            <h1 className={styles.title}>
              Your run, explained. Free, private &amp; entirely in your browser.
            </h1>
            <p className={styles.lede}>
              Drop in a file from your watch and read what actually happened —
              what changed, where, and what might account for it. No account, no
              upload, no limits.
            </p>
          </div>

          <div className={styles.start}>
            <input
              ref={inputRef}
              type="file"
              accept=".fit,.gpx,.gz,.zip,application/gpx+xml,application/zip"
              className={styles.input}
              multiple
              onChange={(event) => handleFiles(event.target.files)}
              disabled={busy}
            />

            {choosing ? (
              <ArchivePicker onPickAnother={() => inputRef.current?.click()} />
            ) : (
              <>
                {/* The box is the target as well as the label for it, so a
                    click anywhere on it opens the picker — which is why the
                    action on the right is a span rather than a second button
                    nested inside this one. */}
                <button
                  type="button"
                  className={styles.dropBox}
                  onClick={() => inputRef.current?.click()}
                  disabled={busy}
                >
                  <span className={styles.dropText}>
                    {busy
                      ? "Reading your run…"
                      : "Drop your .fit or .gpx file here"}
                  </span>
                  <span className={styles.dropAction}>Choose a file</span>
                </button>

                {/* The second route in, and for a first visit usually the
                    better one: most people arrive without a file to hand and
                    will not go and fetch one to find out whether this is worth
                    it. It was a line of small print, which asked them to
                    notice it; it is a control now, which asks them to press
                    it. Still quieter than the box — outlined against the box's
                    fill — because the reader who did bring a file should not
                    have to choose between two things that look equally like
                    the way in. */}
                <div className={styles.demo}>
                  <div className={styles.demoRow}>
                    <button
                      type="button"
                      className={styles.demoButton}
                      onClick={() => void loadDemo()}
                      disabled={busy}
                    >
                      <span className={styles.demoIcon} aria-hidden="true" />
                      See a demo run
                    </button>

                    {/* The nudge.
                        Hidden from assistive technology on purpose. It says
                        nothing the button does not already say — "click here"
                        is meaningless read aloud, and a screen reader has
                        already been told this is a button — so it is decoration
                        in the strict sense: it points, and pointing is a thing
                        only sighted readers can use. */}
                    <span className={styles.nudge} aria-hidden="true">
                      <Squiggle className={styles.nudgeArrow} />
                      <span className={styles.nudgeText}>
                        Click here to try a run
                      </span>
                    </span>
                  </div>

                  {/* What the demo actually is, in figures rather than
                      adjectives. "A demo" could be three invented data points;
                      3 km with a heart rate is a run, and saying which one it
                      is answers the question the button raises. */}
                  <p className={styles.demoNote}>
                    It is a real 3 km run — heart rate, cadence and power, read
                    exactly the way yours would be.
                  </p>
                </div>

                {/* The way in for somebody with no file to find.
                    Under the demo rather than beside the box: connecting an
                    account is a bigger thing to ask than reading a file, and it
                    should not be the first thing this page asks for. Renders
                    nothing at all unless this build has a sign-in service
                    configured — see connect/config.ts. */}
                <ConnectStrava />

                {/* The third route, still at the weight this layout gives an
                    alternative: small print with the verb underlined. */}
                <p className={styles.alternatives}>
                  <span>
                    Cannot find your export?{" "}
                    <a className={styles.textLink} href="#sources">
                      Where to look
                    </a>
                  </span>
                </p>

                {/* Progress for a drop of several files, which has no picker to
                    report into. */}
                {importing && (
                  <p className={styles.error} role="status">
                    Reading run {importing.done} of {importing.total}…
                  </p>
                )}

                {/* A reader with runs already kept here is not on a first
                    visit. The list is the thing they came back for, so it sits
                    directly under the box rather than waiting below the fold. */}
                {hasLibrary && (
                  <div className={styles.library}>
                    <RunList
                      variant="landing"
                      onOpen={(id) => void openFromLibrary(id)}
                    />
                  </div>
                )}
              </>
            )}

            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
          </div>
        </section>

        {/* Each claim the hero could have bulleted, given a section wide enough
            to show the thing it claims instead. */}
        <div className={styles.sections}>
          <Benefits />

          <section className={styles.feature} id="sources">
            <div className={styles.featureText}>
              <h2 className={styles.featureHeading}>
                Whatever you already run with.
              </h2>
              <p className={styles.featureBody}>
                Apple, Strava, Garmin, Coros — a FIT or GPX file from any of
                them, one at a time, several at once, or the whole export zip
                without unzipping it first. Getting the file out is the step
                that actually stops people, so the route for each is here rather
                than in a README.
              </p>
            </div>

            {/* The chips are this section's picture as well as its control —
                five marks that can be told apart at a glance, which is what the
                grid of logos would have been, except that pressing one answers
                the question instead of only illustrating it. */}
            <div className={styles.featureVisual}>
              <SourceGuide />
            </div>
          </section>

          {/* After the sources and before the privacy section, which is the
              order the two arguments have to be made in: sharing is the one
              exception to the claim that follows it, and a reader who met
              "nothing is uploaded" first would have to un-learn it. */}
          <ShareFeature />

          <section className={styles.feature}>
            <div className={styles.featureText}>
              <h2 className={styles.featureHeading}>
                Nothing is uploaded unless you ask.
              </h2>
              <p className={styles.featureBody}>
                No account, no telemetry. Your files are read in this browser,
                kept in this browser, and never leave this machine on their own
                — remove them whenever you like. Read a run with the network
                off, and that is the honest test of the claim.
              </p>
            </div>

            {/* The panel this layout would fill with a code block, filled
                instead with the one list that matters here — and it is empty on
                purpose. */}
            <div className={styles.featureVisual}>
              <div className={styles.factPanel}>
                <p className={styles.factLabel}>Leaves this machine on its own</p>
                <ul className={styles.factList}>
                  <li className={styles.factNone}>Nothing.</li>
                </ul>
                <p className={styles.factNote}>
                  Two things you can ask for, both off until you do. A weather
                  lookup, which sends a coordinate rounded to about eleven
                  kilometres and nothing else. And <strong>Share</strong>, which
                  is the only way a run itself goes anywhere — encrypted here
                  first, with the key kept in the link rather than on the
                  server, and withdrawable whenever you like.
                </p>
              </div>
            </div>
          </section>
        </div>

        <SocialProof />

        {/* Below the proof strip, where the small print belongs: the page above
            makes claims about what a reader gets, so it ends by saying what it
            is not. */}
        <footer className={styles.landingFooter}>
          <p>{DISCLAIMER}</p>
          {/* The page above promises no account, no upload and no limits, and
              means it. This is the only place it asks for anything, and it
              asks after the promise rather than beside it. */}
          <p className={styles.landingSupport}>
            Free, and no plans to be anything else.{" "}
            <a href={SUPPORT_URL} target="_blank" rel="noreferrer noopener">
              Buy me a coffee ☕
            </a>
          </p>
        </footer>
      </main>

      {dragging && (
        <div className={styles.overlay} aria-hidden="true">
          <p className={styles.overlayText}>Drop to read this run</p>
        </div>
      )}
    </div>
  );
}

/**
 * The visit count in the header, or nothing at all.
 *
 * Nothing is the state to get right: before the count arrives, where the
 * function serving it is unreachable, and on a first-ever visit reading one,
 * the badge is simply absent rather than showing a spinner, a zero or a dash.
 * A header that reserves space for a number it might not have would make the
 * bar jump on every load, and a "1" is not proof of anything.
 *
 * The label spells out what the number is — browsers that opened the page, not
 * runs read — because that distinction is the whole honesty of the figure and
 * a badge has no room to print it. Screen readers get the sentence; everyone
 * else gets it on the way to the strip this links to.
 */
function VisitBadge() {
  const visits = useVisitCount();
  if (visits === null || visits < VISITS_SHOWN_FROM) return null;

  const count = visits.toLocaleString();
  return (
    <a
      className={styles.visits}
      href="#proof"
      aria-label={`${count} browsers have opened Run Log — read what that counts`}
    >
      <WindowIcon />
      <span className={styles.visitCount}>{count}</span>
    </a>
  );
}

/**
 * Below this the badge stays off, for the same reason the star count does: a
 * number offered as evidence that other people found this useful says the
 * opposite at four. The strip at the foot still prints whatever the figure is,
 * qualified — it is the glanceable version that has to earn its place.
 */
const VISITS_SHOWN_FROM = 25;

/**
 * A browser window, for a number that counts browsers.
 *
 * An eye would read as views and a person as people, and it is neither: the
 * server sees one browser that kept its localStorage, which is why the window
 * is the honest glyph. Drawn at the weight of the star beside it so the two
 * badges read as a pair.
 */
function WindowIcon() {
  return (
    <svg viewBox="0 0 16 16" className={styles.visitIcon} aria-hidden="true">
      <rect
        x="1.8"
        y="3.2"
        width="12.4"
        height="9.6"
        rx="1.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M1.8 6.4h12.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * The star a GitHub badge counts, drawn rather than typed.
 *
 * The glyph ★ lands at a different weight and baseline in every font this page
 * might fall back to, and this one has to sit level with a number beside it.
 */
function StarIcon() {
  return (
    <svg viewBox="0 0 16 16" className={styles.starIcon} aria-hidden="true">
      <path
        d="M8 1.7l1.9 4 4.4.6-3.2 3.1.8 4.4L8 11.7l-3.9 2.1.8-4.4L1.7 6.3l4.4-.6z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * Accepts a file pasted onto the page.
 *
 * On a Mac the shortest route out of Finder is copy, and someone who has just
 * copied their export will try it. There is no cost to it working.
 */
function usePastedFile(onFiles: (files: FileList | null | undefined) => void) {
  const handler = useRef(onFiles);
  handler.current = onFiles;

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const files = event.clipboardData?.files;
      if (files && files.length > 0) {
        event.preventDefault();
        handler.current(files);
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);
}

/**
 * The hand-drawn arrow beside the demo button.
 *
 * Drawn rather than set in a font: the page ships one typeface, and a marker
 * scrawl is the one thing Inter cannot do. The curve is deliberately not a
 * perfect arc and the two barbs are not the same length — a mechanically
 * exact arrow reads as another piece of interface, which is precisely what a
 * margin note must not look like. It points at the button, and everything
 * about it should say that a person added it afterwards.
 *
 * It draws itself on arrival rather than appearing complete: the stroke is
 * dashed to its own length and the offset animated to zero, which is the
 * cheapest honest way to make a line look written. Under `prefers-reduced-
 * motion` it is simply there, already drawn.
 */
function Squiggle({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 76 46"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      {/* The shaft: a slack curve that sags in the middle and lifts into the
          head, the way a line drawn in one stroke does. */}
      <path
        d="M72 34C50 41 21 37 7 22"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      {/* The head, as two separate strokes at an uneven spread — 25° one side
          of the shaft's own direction and a shade wider the other. */}
      <path
        d="M7 22 L11 34 M7 22 L18 26"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Kept for the tests and callers that render the screen directly. */
export default DropZone;
