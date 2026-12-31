# NeuronDraw — working notes

Static Astro site (GitHub Pages, `base: '/NeuronDraw'`) plus a Cloudflare Worker that proxies
Workers AI. Everything reproducible offline; see "Hard constraints" before running anything.

## Layout

- `src/pages/index.astro` — page shell: hero, `<Generator />`, models, presets, footer.
- `src/components/Generator.astro` — the whole client app: markup, `<script>` (vanilla TS, no
  framework), `<style is:global>` for the `.nd-*` classes.
- `src/lib/{validation,image,api}.ts` — client-side validation, base64 → `Blob`/object-URL
  helpers, `fetch` wrapper (`WorkerApiError` with a stable `code` union) around `/health` and
  `/api/generate`. `normalizeWorkerUrl` is the single gate for Worker URLs: `new URL` parse,
  http/https only, host required, embedded credentials refused.
- `src/lib/history.ts` — localStorage generation history (see "Browser-side contract").
- `src/lib/data.ts` + `src/data/models.json` — single source of truth for the catalogue; the
  component serialises it into `#nd-model-config` so the client and the page share one config.
  `src/data/presets.json` holds the prompt presets, `src/data/site-config.json` the site copy and
  external links; `src/lib/schemas.ts` validates both at build time and `src/lib/paths.ts` builds
  base-aware internal links.
- `worker/src/` — Worker entry (`index.ts`), `cors.ts`, `auth.ts`, `errors.ts`, `normalize.ts`,
  `validate.ts`, `models.ts`, `adapters/{schnell,klein}.ts`.
- `worker/wrangler.toml` — Worker name, `main`, `compatibility_date`, the `AI` binding, the
  `ALLOWED_ORIGIN` allowlist, and a commented-out `[[ratelimits]]` block.
- `.github/workflows/deploy.yml` — CI: verification and build on push, PR, and dispatch; deploy only
  on non-PR runs. `PUBLIC_WORKER_URL` comes from `vars.`, never `secrets.`, and a grep step refuses
  to publish if a secret-shaped string reaches `dist/`.
- `README.md` — user-facing setup, commands, data edits, storage/security summary, deploy steps, and
  the unverified-until-live checklist. `CHANGELOG.md` — phase history (Keep a Changelog), no tags or
  releases yet.
- `scripts/verify-contract.mjs` — post-deploy contract check against a real Worker: free by default
  (`/health`, preflight, rejected generate), billed only with `--live --confirm-neurons`. Never
  prints base64 or `APP_KEY`, never retries, exit `2` on bad arguments.
- `tests/` — frontend unit tests (`node:test`): `api`, `image`, `validation`, `history`,
  `browser-globals`, plus `tests/setup.mjs`, a resolve hook that lets Node import the `.ts` modules
  with extensionless specifiers (Node runs them with type stripping). Typechecked separately via
  `tsconfig.tests.json`, which sets `"types": ["node"]` and inherits the strict base config.
- `tsconfig.json` sets `"types": []` and excludes `node_modules` so `@types/node` never reaches the
  browser typecheck. Node globals still leak into `src/` through `astro/client` → `vite` →
  `/// <reference types="node" />`, which a `types` list cannot block — `tests/browser-globals.test.ts`
  fails the suite if `src/` ever uses `process.env`, `Buffer`, `require(`, `__dirname`, or `node:`.

## Commands

- `npm run dev` — Astro dev server.
- `npm run build` — static build into `dist/`.
- `npm run preview` — serve `dist/`.
- `npm test` — frontend tests: `node --import ./tests/setup.mjs --test tests/*.test.ts`.
- `npm run typecheck:tests` — `tsc -p tsconfig.tests.json --noEmit`, typechecks `tests/`.
- `npm run test:worker` — `vitest run` in `worker/` (120 tests).
- `npx tsc --noEmit` — typecheck of `src/` (excludes `dist`, `worker`, `tests`, `node_modules`).
  `import.meta.env` is typed by the `astro/client` reference in the committed `src/env.d.ts`; the
  gitignored `.astro/types.d.ts` also provides it, so CI runs `npx astro sync` first.
- `npx astro sync` — regenerates `.astro/types.d.ts` after a fresh clone.
- `npx astro check` — must stay at 0 errors.
- `cd worker && npx wrangler deploy --dry-run` — bundle check only.

## Hard constraints

- No `wrangler deploy`, no `wrangler dev --remote`, and no live Workers AI calls from this
  environment: that spends the account's neuron allocation.
- Verification of the generate flow uses a throwaway Node harness outside the repo that serves
  `dist/` and answers `/health` + `/api/generate` with canned payloads. Point the "Worker URL"
  field at it; nothing in the repo depends on the harness.
- Worker origin allowlist is exact-origin matching (`ALLOWED_ORIGIN`, comma separated). A path
  prefix match is not enough.

## Security posture (verified locally)

- Worker responses always carry `cache-control: no-store` and `x-content-type-options: nosniff`;
  preflight `204`s carry `no-store`. Asserted in `worker/test/http.test.ts` for `/health`,
  successful `/api/generate`, and error responses.
- CORS is exact-origin matching with `Vary: Origin`; `403 forbidden_origin` before any handler.
  `X-App-Key` is compared in constant time over SHA-256 digests and is inert until `APP_SECRET`
  is set. Bodies are capped at 16 KiB (declared `Content-Length` checked before reading), and
  `Content-Type` must be `application/json`. Neither Worker nor client retries.
- No `innerHTML`/`outerHTML`/`eval`/`new Function`/`document.write` anywhere in `src/` or `dist/`.
  The only `set:html` is `#nd-model-config`, which escapes `<` to `\u003c`.
- `X-App-Key` is written to `sessionStorage` only (never `localStorage`, never bundled), is not
  sent by `GET /health`, and never appears in a console log (there are no `console.*` calls in
  `src/`). Worker logs are limited to an upstream error code. HTTP header names are
  case-insensitive (`Headers.get()` lowercases), so header casing is not a compatibility question;
  only a live preflight and Workers Free-plan behaviour remain unverified. No Worker error response
  echoes upstream messages, prompts, tokens, request headers, or stack traces — only
  `{ error: { code, message } }` with fixed messages.
- `@types/node` is a devDependency for `tests/` only. `npm audit --omit=dev` still reports 5
  findings (3 moderate, 2 high) because `astro` is a production dependency, but the chain is
  `astro → svgo → css-select → {css-what, domutils}`, reached by astro's build-time CSS/SVG
  pipeline. None of it appears in `dist/`. `npm audit fix --force` is the only offered fix and it
  downgrades to `astro@5.15.9`, so it stays unapplied.
- CSP is intentionally absent: a `<meta>` policy would need `'unsafe-inline'` for the two inline
  theme scripts and the inlined component `<style>`, plus `connect-src` for a Worker origin that
  is only known at runtime. That policy buys close to nothing, so it is deferred until the origin
  is fixed and a build-time hash integration exists.

## Unverified facts (do not restate as confirmed)

- `[[ratelimits]]` in `worker/wrangler.toml` is commented out and unverified on the Workers Free
  plan; the Worker guards with `if (env.RATE_LIMITER)` so it runs without the binding.
- `worker/src/errors.ts` treats internal code `4006` as a quota alias. It is not in Cloudflare's
  published error table; the mapping is a guess kept deliberately.
- `flux-1-schnell` per-step billing is ambiguous: 9.60 neurons/step may be flat or per 512×512
  tile, so the site quotes a range (≈57–173 images/day) rather than a single figure.
- The klein 2048-character prompt cap and `steps.min = 1` are app-level choices, labelled as such
  in `promptLimitNote` and the per-model hint; the provider document's only hard limit is a
  maximum of 8 steps. `guidance` has no documented range, so it stays an unbounded number input.

## Browser-side contract

- Worker URL: `import.meta.env.PUBLIC_WORKER_URL`, overridable in the UI and persisted in
  `localStorage` under `neurondraw:worker-url`. The value is validated by `normalizeWorkerUrl` on
  the input `change` event and again when restored: a stored value that is not an absolute
  http(s) URL is deleted instead of restored, and an invalid edit is never written to storage.
- `X-App-Key`: kept in `sessionStorage` under `neurondraw:app-key`; sent only when non-empty,
  and `/health` never sends it.
- Payload: `{ model, prompt, params }`. `flux-1-schnell` sends `steps` only; the klein models send
  `width`/`height` and optional `seed`/`guidance` and never send `steps`.
- Response: `{ image, mime, ext, model, width, height, ms }`; the client converts base64 (padded
  or unpadded) to a `Blob`, revokes the previous object URL before showing a new image.
- All prompt/response text reaches the DOM through `textContent`, never `innerHTML`.
- Copy prompt is always visible but disabled while there is nothing to copy; it copies the current
  field, falls back to the last generated prompt, and flashes `Copied` / `Copy failed` for 1.6 s.
- History lives in `localStorage` under `neurondraw:history` as `{ version, items }`. It stores
  prompt, model, sent params, mime/ext, width/height, elapsed ms and a 160 px JPEG thumbnail
  (max 40 KB); never the full-size image, the Worker URL, or the app key. Capped at 20 items and
  1.5 MB, oldest evicted first. `version` is compared exactly: a mismatch resets the list.
- Stored history is untrusted on read: `sanitizeHistoryItem` re-validates every field, allows only
  `data:image/(jpeg|webp|png);base64,` thumbnails, and drops duplicate ids. Read failures never
  throw; they surface as a warning string in `#nd-history-note`.
- Reuse fills the form only (prompt, model, params filtered by `filterParamsForModel`) and never
  starts a request. Clear history is two-step: arm, then confirm within 6 s.

## Gotchas

- `#nd-model-config` escapes `<` to `\u003c` so a preset or prompt cannot close the script tag.
- The component's global CSS is inlined into `dist/index.html`, not emitted as a separate asset;
  grep the HTML when checking that styles survived a build.
- `base64ToBytes` must return `Uint8Array<ArrayBuffer>` (not `Uint8Array<ArrayBufferLike>`) or the
  `Blob` constructor fails typecheck on TS 6.
- Tailwind v4 provides layout utilities; the `.nd-*` classes carry component styling because they
  rely on the `--color-*` tokens from `src/styles/global.css`.
- Thumbnail generation degrades to `null` instead of failing the save. An undecodable image (the
  old 1x1 mock PNG in the manual harness was one) leaves the entry in the list with a "No thumbnail"
  placeholder, so a missing thumbnail is not automatically an app bug.
