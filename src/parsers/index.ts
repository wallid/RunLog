import { ParseError, type RawActivity } from "./types";
import { STRAVA_PAYLOAD_FORMAT } from "./strava/types";

export { ParseError };
export type { RawActivity, RawSample } from "./types";

/**
 * Reads an uploaded activity file.
 *
 * The format is detected from the content rather than the extension, because
 * exports are routinely renamed. FIT files start with a header whose bytes 8-11
 * spell `.FIT`; GPX is XML.
 *
 * The third format is not a file anybody has: it is what a run imported from
 * Strava is kept as, so that a run pulled over an API can be stored, listed and
 * reopened by the same library code that handles a watch's own file. Nobody
 * uploads one, but the parse path is shared rather than special-cased, so an
 * imported run and an uploaded one cannot drift apart.
 */
export async function parseFile(file: File | Blob, fileName?: string): Promise<RawActivity> {
  const buffer = await file.arrayBuffer();
  const format = detectFormat(buffer, fileName);

  if (format === "fit") {
    const { parseFit } = await import("./fit/parseFit");
    return parseFit(buffer);
  }

  if (format === "gpx") {
    const { parseGpx } = await import("./gpx/parseGpx");
    const text = new TextDecoder("utf-8").decode(buffer);
    return parseGpx(text);
  }

  if (format === "strava") {
    const [{ adaptStrava }, { readStravaPayload }] = await Promise.all([
      import("./strava/adapt"),
      import("./strava/payload"),
    ]);
    return adaptStrava(readStravaPayload(new TextDecoder("utf-8").decode(buffer)));
  }

  throw new ParseError(
    "This file is not a FIT or GPX activity. Export your run as .fit or .gpx and try again.",
    "unsupported",
  );
}

export function detectFormat(
  buffer: ArrayBuffer,
  fileName?: string,
): "fit" | "gpx" | "strava" | "unknown" {
  const bytes = new Uint8Array(buffer);

  if (bytes.length >= 12) {
    const headerSize = bytes[0];
    const signature = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if ((headerSize === 12 || headerSize === 14) && signature === ".FIT") return "fit";
  }

  // Look past any byte-order mark or leading whitespace for an XML declaration.
  const head = new TextDecoder("utf-8").decode(bytes.slice(0, 512)).trimStart();
  if (head.startsWith("<?xml") || head.startsWith("<gpx")) {
    return head.includes("<gpx") || head.includes("<trk") ? "gpx" : "unknown";
  }

  // A run imported from Strava. Recognised by the marker rather than by the
  // name, and only in the first few hundred bytes, because `format` is written
  // as the first key of the object for exactly this check.
  if (head.startsWith("{") && head.includes(STRAVA_PAYLOAD_FORMAT)) return "strava";

  const lower = fileName?.toLowerCase() ?? "";
  if (lower.endsWith(".fit")) return "fit";
  if (lower.endsWith(".gpx")) return "gpx";
  if (lower.endsWith(".strava.json")) return "strava";

  return "unknown";
}
