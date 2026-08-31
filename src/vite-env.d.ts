/// <reference types="vite/client" />

declare module "*.module.css" {
  const classes: Readonly<Record<string, string>>;
  export default classes;
}

/**
 * Where the Strava sign-in service lives, when this build has one.
 *
 * Absent by default, and the feature is absent with it — see
 * `src/connect/config.ts`. Declared rather than read loosely so that a typo in
 * the name is a build error instead of a button that silently never appears.
 */
interface ImportMetaEnv {
  readonly VITE_CONNECT_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
