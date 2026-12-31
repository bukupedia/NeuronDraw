# Changelog

All notable changes to NeuronDraw are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project intends to follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Status: no released version, no git tags, and no live deployment yet. `package.json` still says
`0.1.0`, every entry below is local, and behaviour was verified against a local harness rather than
a deployed Worker. The workspace clone is shallow, so the history listed here is what the commits
themselves record.

## [Unreleased]

### Fixed — CI typecheck on a fresh checkout

- `npx tsc --noEmit` failed in CI with `src/lib/paths.ts(1,26): error TS2339: Property 'env' does
  not exist on type 'ImportMeta'`, because the gitignored `.astro/types.d.ts` is what supplies the
  `astro/client` reference locally. Added a committed `src/env.d.ts` with that reference, and
  `deploy.yml` now runs `npx astro sync` ahead of `Typecheck src`. No strictness settings changed.

### Changed — Phase 6C: polish

- `verify-contract.mjs` now requires the `WEBP` tag at offset 8 as well as the `RIFF` header, so a
  WAVE or AVI container is no longer accepted as a WebP image; buffers under 12 bytes are rejected
  without throwing. `deploy.yml` adds a `node --check` step for the script.

### Added — Phase 6B: post-deploy contract check

- `scripts/verify-contract.mjs`: zero-dependency Worker contract check. Free mode covers `/health`
  headers and model metadata, CORS preflight, and a rejected `POST /api/generate`; `--live
  --confirm-neurons` runs one billed call per model and verifies magic-byte MIME, dimensions, and
  elapsed time without printing base64. `flux-2-klein-9b` needs an extra `--include-9b`.
- `deploy.yml`: the `dist/` secret check now also catches `CLOUDFLARE_ACCOUNT_ID` and private key
  blocks, and only treats a 32-hex string as a secret when it sits next to a credential-shaped
  identifier, so build hashes and UUIDs no longer risk a false positive.

### Added — Phase 6A: documentation and GitHub Pages workflow

- `README.md` rewritten for a fresh clone: scope and deferred features, prerequisites, setup, a
  command reference, data customisation, browser storage and security posture, Worker and Pages
  deployment, and a pre-launch verification table.
- `CHANGELOG.md` added (this file).
- `.github/workflows/deploy.yml`: verification and build on push, pull request, and manual dispatch;
  deployment only on non-PR runs, with `pages: write` and `id-token: write` scoped to the deploy job
  and a secret-shaped-string check against `dist/` before publishing.

### Changed — Phase 5 close-out (`5b18f75`, 2026-12-30)

- `tests/` is now typechecked: `@types/node` 24.19.5 as a root devDependency, `tsconfig.tests.json`,
  and an `npm run typecheck:tests` script.
- Root `tsconfig.json` sets `"types": []` and excludes `node_modules`, so `@types/node` does not
  reach the browser typecheck as an auto-included global.
- `tests/browser-globals.test.ts` fails if `src/` uses `process.env`, `Buffer`, `require(`,
  `__dirname`, `__filename`, or `node:` imports. Those globals still enter the browser program
  through `astro/client` → `vite` → `/// <reference types="node" />`, which a `types` list cannot
  block.
- Fixture loaders in `tests/api.test.ts` and `tests/validation.test.ts` now run `ModelsFileSchema.parse`
  before `toClientModel`, fixing two real type errors.

### Fixed — Phase 5 (`23e6e82`, 2026-12-30)

- Worker URLs are validated by parsing with `new URL`: only absolute `http(s)` with a host pass, and
  embedded credentials are refused. Previously a scheme prefix passed, and a value restored from
  `localStorage` was not validated at all.
- The Generator validates `neurondraw:worker-url` on the change event, never persists an invalid
  value, and deletes an unusable stored value instead of restoring it.

### Added — Phase 5 (`23e6e82`, 2026-12-30)

- Test coverage for `cache-control: no-store` and `x-content-type-options: nosniff` on `/health`,
  successful `/api/generate`, and error responses.
- `javascript:`, `data:`, `file:`, `blob:`, protocol-relative, hostless, and credentialed Worker URL
  cases.
- `AGENTS.md`: security posture section covering headers, CORS, constant-time key comparison, body
  cap, absent XSS sinks, `X-App-Key` scope, and the deferred CSP.

### Added — Phase 4 (`b94ad9d`, 2026-12-30)

- Local generation history in `localStorage` under `neurondraw:history`: last 20 runs, 160 px JPEG
  thumbnails, ~1.5 MB budget, never the full-size image. Read-time sanitisation drops records that
  do not survive the schema, `Reuse` refills the form without generating, and clearing takes two
  steps.
- `tests/history.test.ts` (31 tests) covering ordering, caps, corrupted payloads, version mismatch,
  the thumbnail allowlist, quota pressure, removal, parameter filtering, and thumbnail scaling.

### Changed — Phase 3 close-out (`39a8ff0`, 2026-12-30)

- Copy prompt is always available rather than tied to the last result.
- Documentation and test assertions tightened around the copy button.

### Added — Phase 2C and Phase 3 (`801f194`, 2026-12-30)

- Astro frontend wired to the Worker: `src/lib/api.ts` (typed `WorkerApiError`, `/health` and
  `/api/generate` clients), `src/lib/image.ts` (base64 decoding without `fetch("data:")`),
  `src/lib/validation.ts`, and the `src/components/Generator.astro` form.
- Frontend test suite (`tests/api.test.ts`, `tests/image.test.ts`, `tests/validation.test.ts`) plus
  `tests/setup.mjs`, a resolve hook for extensionless TypeScript imports.
- `AGENTS.md` added.

### Added — Phase 1 and 2A (`26ce0a7`, 2026-12-30)

- Static Astro shell: base layout, theme handling, Tailwind CSS 4 via `@tailwindcss/vite`, favicon,
  `astro.config.mjs` with `base: '/NeuronDraw'`.
- Validated static data (`src/data/models.json`, `presets.json`, `site-config.json`) loaded through
  Zod schemas that fail the build instead of shipping broken UI.
- `.env.example`, `.gitignore`, and the package manifests with lockfiles.

### Added — Phase 2B (`0bf05f2`, 2026-12-30)

- Cloudflare Worker skeleton: entry point, adapters for `flux-1-schnell` (JSON transport) and the
  klein models (multipart), exact-origin CORS, optional `X-App-Key` auth, request validation, error
  mapping, and a 16 KiB body cap.
- `worker/wrangler.toml` with the `AI` binding and the `ALLOWED_ORIGIN` allowlist.
- Worker test suite (`vitest`) covering adapters, auth, HTTP, normalisation, parity, and validation.

### Added — initial commit (`9674f0e`, 2026-12-30)

- Repository bootstrap with a two-line `README.md`.
