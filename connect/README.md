# Run Log Connect

Signs a runner in to Strava so the run log can read their activities, instead of
asking them to find the file their watch wrote.

It is a separate program from the site — its own deployment, its own lifetime —
and it signs in through a Strava application whose credentials live in the
repository's `.env`. It asks that application for `activity:read_all` and
nothing else, and nothing in it or in the page calls an endpoint that could
change anything.

One thing is worth stating plainly, because the page makes a promise about it:
Strava grants permission **per application**, not per request. The maintainer's
deployment shares its application with a separate command line tool that *does*
rewrite titles, so an athlete who has granted that tool write access has granted
it to the application both share, and a token issued to the browser afterwards
can carry the grant even though the browser never asked for it. The page's
wording — "it asks only to read, and never writes" — is true as written. If you
want that to be a guarantee rather than a claim, register a Strava application
for this service alone and put its id and secret here; nothing else changes.

## What it does, and what it deliberately does not

It holds the Strava application secret and performs the two calls that need it:
trading an authorisation code for tokens, and renewing them later. That is all.

Everything else goes straight from the browser to Strava. Their API sends
`access-control-allow-origin: *` and accepts an `authorization` header
cross-origin, so the activity list and the per-point streams — the run data,
the part worth protecting — never pass through this service.

There is no database, no session store, no cookie and no log of what anybody
opened. Tokens are handed to the browser in the **fragment** of the redirect
back, which is never sent to a server, and the page wipes them out of the
address bar as soon as it has read them.

```
browser ──► /start ──► strava.com/oauth/authorize        (consent)
        ◄── /callback ◄── strava.com                     (code → tokens, in the fragment)
browser ────────────────► strava.com/api/v3/...          (every run, direct)
browser ──► /refresh ───► strava.com/oauth/token         (renewal only)
```

## Running it locally

Against the real Strava API, with the application already set up, and with
nothing to change on Strava's side:

```sh
npm run connect:dev      # http://localhost:8787
```

That reads `STRAVA_CLIENT_ID` and `STRAVA_CLIENT_SECRET` out of the repository's
`.env`, writes them to `connect/.dev.vars` where Wrangler looks for them, and
starts the Worker. Both files are gitignored.

It works untouched because the callback lands on `http://localhost:8787/callback`
and the application's **Authorization Callback Domain** is `localhost` — Strava
checks the domain and ignores the port, so anything else of yours coming back to
localhost is covered by the same setting.

Then tell the site where the service is, in the same `.env`:

```
VITE_CONNECT_URL=http://localhost:8787
```

and `npm run dev`. Without that variable there is no Strava button at all — no
markup, no code path reached — which is the right default for a checkout that is
not working on this.

## Deploying it

**The callback domain is the one thing that has to change, and it has a cost.**
A Strava application has exactly one Authorization Callback Domain. This service
runs at `connect.runlogapp.com`, so setting it to `runlogapp.com` covers this
and anything else under that domain — Strava matches every host beneath the one
it is given. What it stops covering is `localhost`, so any other sign-in of
yours that comes back there will be refused until it is pointed back.

Two things soften that, and they are worth knowing before deciding:

- **Sessions already signed in keep working.** A refresh does not use the
  callback at all, so an existing grant survives the change indefinitely. Only
  a *new* sign-in through the old address is affected.
- **A second Strava application removes the conflict entirely**, and is also
  what turns the read-only claim above into a guarantee. Two values in
  `wrangler.jsonc`, and nothing in this code changes.

With that decided:

```sh
# 1. Put the application id in wrangler.jsonc (public; it is in the sign-in URL)
#    and check ALLOWED_ORIGINS lists every origin that may sign in.
npm run connect:secret     # 2. the client secret, out of band
npm run connect:deploy     # 3. ship it
```

**4. Point the live site at it.** The build only offers the Strava button when
it knows where this service is:

```sh
VITE_CONNECT_URL=https://connect.runlogapp.com npm run build
```

For the deployed site that is a repository *variable* named `VITE_CONNECT_URL`
(Settings → Secrets and variables → Actions → Variables) — the deploy workflow
already passes it through. It is a public URL that ends up in the bundle, so a
variable and not a secret.

`ALLOWED_ORIGINS` in [`wrangler.jsonc`](wrangler.jsonc) is the list of origins
allowed to start a sign-in and receive the tokens: whole origins, scheme
included, comma-separated, no wildcards. Anything not on it is refused twice —
once when it asks, and again when the code comes back.

## Working on it

```sh
npm run connect:dev      # wrangler dev, on localhost
npm test                 # connect/worker.test.ts runs with everything else
npx tsc -p connect       # the service's own typecheck; `npm run build` does this too
```

The tests worth reading first are the refusals in `worker.test.ts`. A redirector
that will bounce to any address it is handed is an open redirect, and a code
spent for a page nobody authorised is somebody else's account — both are one
missing check away, and the happy path passes just as well without them.

## Before this goes public

Strava's API agreement requires their own artwork for the sign-in button and a
"Powered by Strava" attribution wherever their data appears. The attribution is
in place; the button currently uses a drawn stand-in at the right colour with
the right words, and the official asset from the Strava brand kit should replace
it — see `StravaMark` in `src/connect/ConnectStrava.tsx`.

**The athlete cap is what a public launch runs into first, before any rate
limit.** A Strava application starts able to serve exactly *one* athlete — its
owner. Ten is a self-serve upgrade in the API settings dashboard; anything
beyond ten needs the app submitted for review through the Developer Program
form, and Strava's brand guidelines are part of what is reviewed, which is what
makes the stand-in button above a launch blocker rather than a detail. Until the
cap is raised, a second person signing in is refused by Strava, not by anything
here.

Rate limits are the second wall and a distant one: 100 non-upload requests every
fifteen minutes and 1,000 a day by default, shared by everything that goes
through the application. A listing is one call and importing a run is three.
