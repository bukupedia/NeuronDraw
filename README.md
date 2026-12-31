# NeuronDraw

Text-to-image web app for Cloudflare Workers AI (`FLUX.1 schnell`, `FLUX.2 klein 4B`, `FLUX.2 klein 9B`).
Built with Astro 7 and Tailwind CSS 4, published as a static site to GitHub Pages at
<https://bukupedia.github.io/NeuronDraw/>, and backed by a small Cloudflare Worker that owns the
`env.AI` binding.

The browser never holds a Cloudflare credential. It sends `{ model, prompt, params }` to the Worker,
the Worker calls Workers AI, and the image comes back as base64 that the page turns into a blob URL.

## Scope

Implemented (MVP):

- Model switcher across the three FLUX models, with per-model parameter fields (steps, width,
  height, seed, guidance) and per-model help copy.
- Client-side validation before anything leaves the tab, plus a typed error surface for every
  Worker and provider failure mode.
- Download with a sanitised filename, copy-prompt, and preset prompts from `src/data/presets.json`.
- Local generation history: last 20 runs in `localStorage` with 160 px thumbnails.
- Optional `X-App-Key` support for a Worker protected by `APP_SECRET`.

Not implemented yet — do not document these as working:

- Image-to-image. The provider exposes `input_image_0..3`, but the app sends text prompts only.
- `src/content/` Markdown collections (`guides/`, `changelog/`) and a dedicated `faq.astro` page.
  All site copy currently lives in components and `src/data/site-config.json`.
- Server-side rendering. Every page is prerendered; there is no Astro adapter.

## Prerequisites

- Node.js `>= 22.23.4` (developed and tested on `v24.22.3`) and npm.
- No Cloudflare account is needed to build, test, or preview the site.

## Local setup

```bash
git clone https://github.com/bukupedia/NeuronDraw.git
cd NeuronDraw
npm ci
npm --prefix worker ci

cp .env.example .env                           # set PUBLIC_WORKER_URL (public, not a secret)
cp worker/.dev.vars.example worker/.dev.vars   # only when running `wrangler dev` locally

npm run dev                                    # http://localhost:4321
```

`PUBLIC_WORKER_URL` is compiled into the static output, so it must not contain a secret. Leave it
unset and the site still builds: the generator shows a "not configured" state, and a Worker URL can
still be typed into Connection settings for that browser only.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Astro dev server on port 4321. |
| `npm run build` | Static build into `dist/`. |
| `npm run preview` | Serve the built `dist/` locally. |
| `npm test` | Frontend unit tests (`node:test`, no browser needed). |
| `npm run typecheck:tests` | Typecheck `tests/` via `tsconfig.tests.json` (`"types": ["node"]`). |
| `npx tsc --noEmit` | Typecheck `src/` with Astro's strict config. |
| `npx astro sync` | Regenerate gitignored `.astro/types.d.ts` and `src/env.d.ts` types. Run it before `npx tsc --noEmit` on a fresh clone. |
| `npx astro check` | Astro + TypeScript diagnostics; must stay at 0 errors. |
| `npm run test:worker` | `vitest run` inside `worker/` (wraps `npm --prefix worker test`). |
| `cd worker && npx tsc --noEmit` | Typecheck the Worker with `@cloudflare/workers-types`. |
| `cd worker && npx wrangler deploy --dry-run` | Bundle the Worker and print bindings. No upload, no auth, no neurons spent. |

`npm ci` works in both directories and is lockfile-exact; keep `package-lock.json` and
`worker/package-lock.json` committed.

`.astro/` is gitignored, so a fresh clone has no generated Astro types until `npm run dev`,
`npx astro sync`, `npx astro check`, or `npm run build` runs. `src/env.d.ts` (committed) supplies
the `astro/client` reference that types `import.meta.env`, so `npx tsc --noEmit` works right after
`npm ci`; CI still runs `npx astro sync` before it so generated and local types agree.

## Customising the data

Static data is validated with Zod at build time, and a bad file fails the build with a readable
message (`Invalid static data in src/data/models.json: ...`) instead of shipping a broken UI.

| File | Contents |
| --- | --- |
| `src/data/models.json` | Model catalogue: ids, labels, transport (`json`/`multipart`), parameter support, defaults, limits, neuron costs. `defaultModelId` names the preselected model. |
| `src/data/presets.json` | Prompt presets rendered in the "Prompt presets" section. |
| `src/data/site-config.json` | Site name, tagline, description, free-tier neuron total, links. |

`worker/src/models.ts` mirrors the parts of the catalogue the Worker enforces (parameter support,
boundaries, prompt caps) and `worker/test/parity.test.ts` fails when the two drift. When you change a
model's parameters or limits, change both files and run `npm run test:worker`.

## Browser storage and security posture

| Key | Storage | Notes |
| --- | --- | --- |
| `neurondraw:theme` | `localStorage` | `light` / `dark`. |
| `neurondraw:worker-url` | `localStorage` | Absolute `http://` / `https://` only, no embedded credentials. A hand-edited or invalid value is deleted on load instead of being restored. |
| `neurondraw:history` | `localStorage` | Last 20 runs, 160 px JPEG thumbnails, ~1.5 MB budget, never the full-size image. `Reuse` only refills the form; it never generates. |
| `neurondraw:app-key` | `sessionStorage` | Optional `X-App-Key`. Per-tab, never bundled, never written to `localStorage`, never sent to `/health`. |

Worker-side posture:

- `ALLOWED_ORIGIN` is exact-origin matching (comma separated, no paths, no wildcards). It is a CORS
  policy, **not** authentication: any non-browser client can spoof `Origin`. Real access control is
  Cloudflare's, or `APP_SECRET` with `X-App-Key` compared in constant time.
- Requests are capped at 16 KiB, must be `application/json`, and preflight `204`s plus every
  response carry `cache-control: no-store` and `x-content-type-options: nosniff`.
- The returned MIME type is derived from magic bytes, not from provider metadata.
- Upstream content-policy rejections surface as errors. The app does not attempt to bypass prompt
  filters.
- Neither the client nor the Worker retries a request, so one click is at most one billed run.

## Deploying the Worker

```bash
cd worker
npx wrangler login                   # one-time, opens a browser
npx wrangler deploy                  # publishes neuron-draw-api
npx wrangler secret put APP_SECRET   # optional: enables the X-App-Key check
```

Keep `ALLOWED_ORIGIN` in `worker/wrangler.toml` to bare origins, for example
`https://bukupedia.github.io,http://localhost:4321`. A trailing path breaks exact matching.

Before deploying to production, decide whether `http://localhost:4321` and `http://127.0.0.1:4321`
still belong in `ALLOWED_ORIGIN`. They are there for `npm run dev`; on a public Worker they widen
who may call it from a browser, so most deployments drop them once the site is live.

Workers AI is metered in neurons on the account that owns the Worker: **10,000 neurons/day** on the
Free plan, resetting at 00:00 UTC (07:00 WIB). Remote `wrangler dev` and any live generate call
spend that allocation, and this repository's workflow deliberately keeps both out of automation. On
Workers Free there is no automatic billing: once the daily allocation is gone, requests fail until
the reset.

## Deploying the site to GitHub Pages

1. Repository → Settings → Pages → Build and deployment → Source: **GitHub Actions**.
2. Repository → Settings → Secrets and variables → Actions → **Variables** → add
   `PUBLIC_WORKER_URL` with the deployed Worker origin (`https://<worker>.<subdomain>.workers.dev`).
   It is a Variable, not a Secret: the value ends up in public HTML either way, and `APP_SECRET`
   must never enter the frontend build.
3. Push to `main`. `.github/workflows/deploy.yml` runs the full verification suite, builds with
   `PUBLIC_WORKER_URL`, refuses to publish if a secret-shaped string reaches `dist/`, and deploys
   through `actions/deploy-pages`.

If `PUBLIC_WORKER_URL` is unset, the build still succeeds and the generator shows the "not
configured" state; a visitor can point the page at a Worker through Connection settings.

## Pre-launch live verification checklist

`scripts/verify-contract.mjs` checks a deployed Worker against the contract the frontend expects. It
needs no dependencies beyond Node and spends no neurons unless you ask it to.

```bash
# Free mode: /health, CORS preflight, and one deliberately rejected request.
node scripts/verify-contract.mjs --url https://<worker>.workers.dev \
  --origin https://bukupedia.github.io

# Same, plus the X-App-Key gate. The key comes from the environment only.
APP_KEY=... node scripts/verify-contract.mjs --url https://<worker>.workers.dev \
  --origin https://bukupedia.github.io

# Billed: one real image per model. Needs both flags.
node scripts/verify-contract.mjs --url https://<worker>.workers.dev \
  --live --confirm-neurons            # flux-1-schnell + flux-2-klein-4b
node scripts/verify-contract.mjs --url https://<worker>.workers.dev \
  --live --confirm-neurons --include-9b   # adds ~1364 neurons for klein 9B
```

The URL can also come from `WORKER_URL` or `PUBLIC_WORKER_URL`. Exit codes are `0` pass, `1`
contract failure, `2` bad arguments. Live mode never retries a `429` or `5xx`, never prints base64,
and reminds you to compare the real neuron charge in the Cloudflare dashboard against the
`~57–173 images/day` estimate.

Everything below is unverified until the first real deployment. Treat these as known status, not as
tested behaviour.

| Item | Status |
| --- | --- |
| `flux-1-schnell` per-step billing | Unverified. The UI shows a `~57–173 images/day` range because the per-step neuron rate is not documented. |
| `[[ratelimits]]` binding | Unverified on the Workers Free plan; still commented out in `worker/wrangler.toml`. The Worker guards with `if (env.RATE_LIMITER)`, so it runs fine without it. |
| Real-browser CORS preflight from `https://bukupedia.github.io` | Unverified. Exact-origin matching and `Vary: Origin` are unit-tested; the deployed origin is not. |
| Daily-quota error code | The official code is `3036`. `4006` is an undocumented alias the app also maps; confirm which one the account returns. |
| klein prompt cap and `guidance` bound | 2048 characters is an app-level cap and `guidance` is accepted as any finite number: the provider documents neither. |
| `<meta>` CSP | Deferred on purpose. It would need `'unsafe-inline'` for the inline theme scripts and inlined CSS plus a runtime-chosen `connect-src`, which buys almost nothing. |
| `npm audit` findings | 5 at the root (3 moderate, 2 high), all under `astro → svgo → css-select`; build-time only, none of it appears in `dist/`. The only offered fix downgrades Astro, so it stays unapplied. |

## Repository layout

| Path | Purpose |
| --- | --- |
| `src/pages/`, `src/layouts/`, `src/components/` | Astro pages, shared layout, and the generator component. |
| `src/lib/` | Validation, Worker client, image decoding, history, static-data loading. |
| `src/data/` | Validated static data (models, presets, site config). |
| `worker/` | Cloudflare Worker: adapters, CORS, auth, validation, error mapping, tests. |
| `tests/` | Frontend unit tests plus `tests/setup.mjs`, a resolve hook for extensionless TypeScript imports. |
| `scripts/verify-contract.mjs` | Post-deploy contract check. Free by default, billed live mode behind two flags. |
| `.github/workflows/deploy.yml` | Verification, build, and GitHub Pages deployment. |
| `AGENTS.md` | Notes for future contributors and agents: invariants, commands, security decisions. |
| `CHANGELOG.md` | Phase history in Keep a Changelog format. |

There is no `LICENSE` file in this repository yet.
