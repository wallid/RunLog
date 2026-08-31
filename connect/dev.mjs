#!/usr/bin/env node
/**
 * Runs the sign-in service locally, against the real Strava API.
 *
 * The credentials are the ones already in the repository's `.env` — the same
 * Strava application the command line tool signs in through. Wrangler reads
 * secrets from `connect/.dev.vars` rather than from the environment, so this
 * copies the two values across before starting it. Both files are gitignored;
 * nothing here is written anywhere the repository can commit.
 *
 * Copying rather than asking somebody to keep two files in step: a stale
 * `.dev.vars` is a sign-in that fails with Strava blaming the client secret,
 * which is a long way from "you changed the .env and forgot this".
 *
 *   npm run connect:dev
 *
 * The Worker comes up on http://localhost:8787, which is a `localhost`
 * callback — exactly what the existing application is already registered for,
 * so there is nothing to change on Strava's side to work on this.
 */

import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

const NEEDED = ["STRAVA_CLIENT_ID", "STRAVA_CLIENT_SECRET"];

let env;
try {
  env = parse(await readFile(join(root, ".env"), "utf8"));
} catch {
  fail(
    "No .env at the root of the repository.\n" +
      "Copy .env.example to .env and put the Strava application's id and secret in it.",
  );
}

const missing = NEEDED.filter((key) => !env[key]);
if (missing.length > 0) {
  fail(`.env has no value for ${missing.join(" or ")}. See .env.example.`);
}

await writeFile(
  join(here, ".dev.vars"),
  `# Written by connect/dev.mjs from the repository's .env. Do not edit.\n` +
    NEEDED.map((key) => `${key}=${env[key]}`).join("\n") +
    "\n",
  { mode: 0o600 },
);

console.log("Using the Strava application from .env; callback http://localhost:8787/callback\n");

const wrangler = spawn(
  "npx",
  ["wrangler", "dev", "-c", "connect/wrangler.jsonc", ...process.argv.slice(2)],
  { cwd: root, stdio: "inherit" },
);
wrangler.on("exit", (code) => process.exit(code ?? 0));

/** The same three rules `strava/config.ts` reads a .env by, and no more. */
function parse(text) {
  const values = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[trimmed.slice(0, eq).trim()] = value;
  }
  return values;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
