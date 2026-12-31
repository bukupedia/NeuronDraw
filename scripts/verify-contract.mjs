#!/usr/bin/env node
/**
 * Contract check for a deployed NeuronDraw Worker.
 *
 * Default mode spends no neurons: it only exercises /health, CORS preflight, and
 * request validation. Live inference needs `--live --confirm-neurons` and costs
 * one Workers AI run per model.
 *
 * Usage:
 *   node scripts/verify-contract.mjs --url https://<worker>.workers.dev
 *   node scripts/verify-contract.mjs --url ... --origin https://bukupedia.github.io
 *   APP_KEY=... node scripts/verify-contract.mjs --url ... --origin ...
 *   node scripts/verify-contract.mjs --url ... --live --confirm-neurons [--include-9b]
 *
 * Exit codes: 0 pass, 1 contract failure, 2 invalid arguments.
 */

const HEALTH_TIMEOUT_MS = 15_000;
const LIVE_TIMEOUT_MS = 120_000;
const JSON_HEADERS = { 'content-type': 'application/json' };

const EXPECTED_MODELS = ['flux-1-schnell', 'flux-2-klein-4b', 'flux-2-klein-9b'];
const LIVE_PROMPT = 'minimalist ceramic coffee cup on a wooden table, soft daylight';

const LIVE_MODELS = [
  { id: 'flux-1-schnell', params: { steps: 4 }, note: null },
  { id: 'flux-2-klein-4b', params: { width: 512, height: 512 }, note: '512x512 bills at the 1 MP minimum' },
];
const MODEL_9B = { id: 'flux-2-klein-9b', params: { width: 512, height: 512 }, note: '~1364 neurons per image' };

/** Signatures the Worker is expected to return, matched against decoded bytes. */
const MAGIC = [
  { mime: 'image/png', ext: 'png', hint: 'iVBOR', parts: [{ at: 0, bytes: [0x89, 0x50, 0x4e, 0x47] }] },
  {
    mime: 'image/webp',
    ext: 'webp',
    hint: 'UklGR',
    // RIFF is a container format: WAVE/AVI share it, so the WEBP tag at offset 8 is required too.
    parts: [
      { at: 0, bytes: [0x52, 0x49, 0x46, 0x46] },
      { at: 8, bytes: [0x57, 0x45, 0x42, 0x50] },
    ],
  },
  { mime: 'image/jpeg', ext: 'jpg', hint: '/9j/', parts: [{ at: 0, bytes: [0xff, 0xd8, 0xff] }] },
];

const results = [];

function record(passed, label, detail) {
  results.push({ passed, label, detail });
  const mark = passed ? 'ok  ' : 'FAIL';
  console.log(`${mark} ${label}${detail === undefined ? '' : ` — ${detail}`}`);
}

function check(passed, label, detail) {
  record(passed, label, detail);
  return passed;
}

function warn(message) {
  console.log(`warn ${message}`);
}

function section(title) {
  console.log(`\n== ${title} ==`);
}

function usage() {
  return [
    'Usage: node scripts/verify-contract.mjs [--url <https://worker>] [--origin <https://origin>]',
    '                                       [--live --confirm-neurons [--include-9b]]',
    '',
    'Worker URL: --url, else WORKER_URL, else PUBLIC_WORKER_URL.',
    'APP_KEY:    environment variable only. A CLI flag would leak into shell history.',
    '',
    'Default mode is free: /health, CORS preflight, and one rejected /api/generate request.',
    '--live --confirm-neurons runs one billed inference per model (flux-1-schnell,',
    'flux-2-klein-4b), plus flux-2-klein-9b with --include-9b (~1364 neurons).',
    '',
    'Exit codes: 0 pass, 1 contract failure, 2 invalid arguments.',
  ].join('\n');
}

function argError(message) {
  console.error(`error ${message}`);
  console.error(`\n${usage()}`);
  process.exit(2);
}

function parseArgs(argv) {
  const options = { url: null, origin: null, live: false, confirmNeurons: false, include9b: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) argError(`${flag} needs a value.`);
      index += 1;
      return value;
    };
    if (flag === '--url') options.url = next();
    else if (flag === '--origin') options.origin = next();
    else if (flag === '--live') options.live = true;
    else if (flag === '--confirm-neurons') options.confirmNeurons = true;
    else if (flag === '--include-9b') options.include9b = true;
    else if (flag === '--help' || flag === '-h') options.help = true;
    else if (flag.startsWith('--app-key')) argError('APP_KEY must come from the environment, never argv.');
    else argError(`unknown argument: ${flag}`);
  }
  return options;
}

/** Accepts only absolute http(s) URLs with a host and no embedded credentials. */
function parseBaseUrl(value, label) {
  let url;
  try {
    url = new URL(value);
  } catch {
    argError(`${label} is not a valid URL: ${value}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    argError(`${label} must be http: or https:, got ${url.protocol}`);
  }
  if (url.username !== '' || url.password !== '') {
    argError(`${label} must not embed credentials.`);
  }
  if (url.host === '') argError(`${label} needs a host.`);
  return url;
}

function parseOrigin(value) {
  const url = parseBaseUrl(value, '--origin');
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    argError('--origin must be a bare origin (scheme + host + port), no path, query, or fragment.');
  }
  return url.origin;
}

function endpoint(base, path) {
  return `${base.replace(/\/+$/, '')}${path}`;
}

async function request(label, url, init, timeoutMs) {
  const startedAt = Date.now();
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    return { response, ms: Date.now() - startedAt };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    record(false, label, `request failed: ${reason}`);
    return { response: null, ms: Date.now() - startedAt };
  }
}

async function readJson(label, response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    record(false, label, `response is not JSON: ${text.slice(0, 80)}`);
    return null;
  }
}

function includesToken(value, token) {
  if (value === null) return false;
  return value.toLowerCase().split(',').map((part) => part.trim()).includes(token);
}

function describeError(body) {
  if (body === null || typeof body !== 'object' || body.error === undefined) return 'unexpected body shape';
  const { code, message } = body.error;
  return `${code}: ${message}`;
}

function matchesAt(bytes, at, expected) {
  if (bytes.length < at + expected.length) return false;
  return expected.every((byte, offset) => bytes[at + offset] === byte);
}

function detectMagic(bytes) {
  return MAGIC.find((entry) => entry.parts.every((part) => matchesAt(bytes, part.at, part.bytes))) ?? null;
}

async function checkHealth(base, origin, appKeyConfigured) {
  section('1. GET /health');
  // Built explicitly rather than filtered, so the assertion below proves the
  // request that went out had no key rather than trusting a later cleanup.
  const headers = { accept: 'application/json' };
  if (origin !== null) headers.origin = origin;

  const { response, ms } = await request('GET /health responds', endpoint(base, '/health'), { headers }, HEALTH_TIMEOUT_MS);
  if (response === null) return false;

  let passed = true;
  passed = check(response.status === 200, 'status 200', `got ${response.status} in ${ms} ms`) && passed;
  passed = check(response.headers.get('cache-control') === 'no-store', 'cache-control: no-store', String(response.headers.get('cache-control'))) && passed;
  passed = check(response.headers.get('x-content-type-options') === 'nosniff', 'x-content-type-options: nosniff', String(response.headers.get('x-content-type-options'))) && passed;

  const body = await readJson('GET /health body is JSON', response);
  if (body === null) return false;

  passed = check(body.ok === true, 'body.ok === true', String(body.ok)) && passed;
  const models = Array.isArray(body.models) ? body.models : [];
  const ids = models.map((model) => model.id);
  passed = check(EXPECTED_MODELS.every((id) => ids.includes(id)), 'catalogue lists all three models', ids.join(', ')) && passed;
  const shaped = models.every(
    (model) =>
      typeof model.id === 'string' &&
      typeof model.label === 'string' &&
      typeof model.enabled === 'boolean' &&
      typeof model.transport === 'string' &&
      typeof model.supports === 'object' &&
      model.supports !== null,
  );
  passed = check(shaped, 'each model entry has id/label/enabled/transport/supports') && passed;

  if (origin !== null) {
    passed = check(response.headers.get('access-control-allow-origin') === origin, 'access-control-allow-origin echoes the origin', String(response.headers.get('access-control-allow-origin'))) && passed;
    passed = check(includesToken(response.headers.get('vary'), 'origin'), 'vary includes origin', String(response.headers.get('vary'))) && passed;
  } else {
    warn('no --origin given, so CORS headers are not exercised. Pass --origin for a browser-path check.');
  }

  const leaked = Object.keys(headers).some((name) => name.toLowerCase() === 'x-app-key');
  const keyDetail = appKeyConfigured ? 'header absent even with APP_KEY set' : 'header absent (APP_KEY unset)';
  passed = check(!leaked, 'X-App-Key never sent to /health', leaked ? 'header was attached' : keyDetail) && passed;
  return passed;
}

async function checkPreflight(base, origin) {
  section('2. OPTIONS /api/generate');
  if (origin === null) {
    warn('skipped: preflight needs --origin.');
    return true;
  }

  const headers = {
    origin,
    'access-control-request-method': 'POST',
    'access-control-request-headers': 'content-type,x-app-key',
  };
  const { response } = await request('OPTIONS /api/generate responds', endpoint(base, '/api/generate'), { method: 'OPTIONS', headers }, HEALTH_TIMEOUT_MS);
  if (response === null) return false;

  let passed = true;
  passed = check(response.status === 204, 'status 204', `got ${response.status}`) && passed;
  passed = check(response.headers.get('access-control-allow-origin') === origin, 'access-control-allow-origin echoes the origin', String(response.headers.get('access-control-allow-origin'))) && passed;
  const allowMethods = response.headers.get('access-control-allow-methods');
  passed = check(includesToken(allowMethods, 'post'), 'access-control-allow-methods includes POST', String(allowMethods)) && passed;
  const allowHeaders = response.headers.get('access-control-allow-headers');
  passed = check(includesToken(allowHeaders, 'content-type'), 'allow-headers includes Content-Type', String(allowHeaders)) && passed;
  passed = check(includesToken(allowHeaders, 'x-app-key'), 'allow-headers includes X-App-Key', String(allowHeaders)) && passed;
  passed = check(includesToken(response.headers.get('vary'), 'origin'), 'vary includes origin', String(response.headers.get('vary'))) && passed;
  return passed;
}

async function checkInvalidInput(base, origin, appKey) {
  section('3. POST /api/generate with an empty prompt (no inference)');
  const headers = { ...JSON_HEADERS };
  if (origin !== null) headers.origin = origin;
  if (appKey !== null) headers['x-app-key'] = appKey;

  const { response } = await request(
    'POST /api/generate responds',
    endpoint(base, '/api/generate'),
    { method: 'POST', headers, body: JSON.stringify({ model: 'flux-1-schnell', prompt: '' }) },
    HEALTH_TIMEOUT_MS,
  );
  if (response === null) return false;

  if (response.status === 401) {
    const body = await readJson('401 body is JSON', response);
    if (appKey === null) {
      return check(true, 'auth gate reached before validation', `401 ${describeError(body)} (APP_KEY unset; not a failure)`);
    }
    return check(false, 'APP_KEY was rejected', `401 ${describeError(body)}`);
  }

  if (response.status === 403) {
    const body = await readJson('403 body is JSON', response);
    return check(false, 'origin rejected', `403 ${describeError(body)} — add the origin to ALLOWED_ORIGIN`);
  }

  const body = await readJson('400 body is JSON', response);
  let passed = true;
  passed = check(response.status === 400, 'status 400', `got ${response.status}`) && passed;
  passed = check(body?.error?.code === 'invalid_input', 'error.code === invalid_input', String(body?.error?.code)) && passed;
  passed = check(response.headers.get('cache-control') === 'no-store', 'error carries cache-control: no-store', String(response.headers.get('cache-control'))) && passed;
  return passed;
}

function liveModels(include9b) {
  return include9b ? [...LIVE_MODELS, MODEL_9B] : LIVE_MODELS;
}

async function runLiveModel(base, origin, appKey, model) {
  const headers = { ...JSON_HEADERS };
  if (origin !== null) headers.origin = origin;
  if (appKey !== null) headers['x-app-key'] = appKey;

  const { response } = await request(
    `${model.id} responds`,
    endpoint(base, '/api/generate'),
    { method: 'POST', headers, body: JSON.stringify({ model: model.id, prompt: LIVE_PROMPT, params: model.params }) },
    LIVE_TIMEOUT_MS,
  );
  if (response === null) return { passed: false, fatal: true };

  if (response.status !== 200) {
    const body = await readJson(`${model.id} error body is JSON`, response);
    const retryAfter = response.headers.get('retry-after');
    // One attempt only: no retry on 429/5xx, so a quota problem stays visible.
    check(false, `${model.id} returned 200`, `${response.status} ${describeError(body)}${retryAfter === null ? '' : ` (retry-after: ${retryAfter}s)`}`);
    return { passed: false, fatal: true };
  }

  const body = await readJson(`${model.id} body is JSON`, response);
  if (body === null) return { passed: false, fatal: true };

  let passed = true;
  const hasImage = typeof body.image === 'string' && body.image.length > 0;
  passed = check(hasImage, `${model.id} returns image data`, 'base64 never printed') && passed;

  const bytes = hasImage ? Buffer.from(body.image, 'base64') : Buffer.alloc(0);
  const magic = detectMagic(bytes);
  passed = check(magic !== null, `${model.id} image has a known signature`, magic === null ? 'unrecognised bytes' : `${magic.mime} (${magic.hint})`) && passed;
  passed = check(magic !== null && body.mime === magic.mime, `${model.id} mime matches magic bytes`, `${String(body.mime)} vs ${magic === null ? 'unknown' : magic.mime}`) && passed;
  passed = check(magic !== null && body.ext === magic.ext, `${model.id} ext matches mime`, `${String(body.ext)} vs ${magic === null ? 'unknown' : magic.ext}`) && passed;
  passed = check(body.model === model.id, `${model.id} echoes the model id`, String(body.model)) && passed;
  passed = check(typeof body.ms === 'number' && body.ms >= 0, `${model.id} reports elapsed ms`, String(body.ms)) && passed;

  if (model.params.width !== undefined) {
    passed = check(body.width === model.params.width && body.height === model.params.height, `${model.id} reports requested dimensions`, `${String(body.width)}x${String(body.height)}`) && passed;
  } else {
    passed = check(body.width === null && body.height === null, `${model.id} reports null dimensions`, `${String(body.width)}x${String(body.height)}`) && passed;
  }

  console.log(`     ${model.id}: ${bytes.length} bytes, ${String(body.mime)}/${String(body.ext)}, ${String(body.width)}x${String(body.height)}, ${String(body.ms)} ms`);
  if (model.note !== null) console.log(`     note: ${model.note}`);
  return { passed, fatal: false };
}

async function runLive(base, origin, appKey, include9b) {
  section('4. Live inference (billed)');
  console.log(`prompt: "${LIVE_PROMPT}"`);
  console.log('one call per model, no retries. Check the Workers AI dashboard afterwards for the real charge.');

  let passed = true;
  for (const model of liveModels(include9b)) {
    const outcome = await runLiveModel(base, origin, appKey, model);
    passed = passed && outcome.passed;
    if (outcome.fatal) {
      console.log('stopping: a failed live call is not retried.');
      break;
    }
  }
  console.log('\nReminder: open the Cloudflare Workers AI dashboard and compare the recorded');
  console.log('neuron charge against the ~57–173 images/day estimate for flux-1-schnell.');
  return passed;
}

function summarize() {
  const failed = results.filter((entry) => !entry.passed);
  section('Summary');
  console.log(`${results.length - failed.length}/${results.length} checks passed.`);
  for (const entry of failed) console.log(`FAIL ${entry.label}${entry.detail === undefined ? '' : ` — ${entry.detail}`}`);
  return failed.length === 0;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return 0;
  }

  if (options.live && !options.confirmNeurons) {
    console.error('refusing to run live inference: --live also needs --confirm-neurons.');
    console.error('live mode spends real neurons on the Workers AI free allocation (10,000/day).');
    console.error('re-run with --live --confirm-neurons, or drop --live for the free checks.');
    return 2;
  }
  if (options.confirmNeurons && !options.live) {
    warn('--confirm-neurons without --live: staying in free mode, nothing will be generated.');
  }

  const rawUrl = options.url ?? process.env.WORKER_URL ?? process.env.PUBLIC_WORKER_URL ?? null;
  if (rawUrl === null || rawUrl.trim() === '') {
    argError('no Worker URL. Pass --url or set WORKER_URL / PUBLIC_WORKER_URL.');
  }
  const base = parseBaseUrl(rawUrl.trim(), 'Worker URL').href;
  const origin = options.origin === null ? null : parseOrigin(options.origin);
  const appKey = process.env.APP_KEY === undefined || process.env.APP_KEY === '' ? null : process.env.APP_KEY;

  console.log(`target: ${base}`);
  console.log(`origin: ${origin === null ? '(none: CORS checks skipped)' : origin}`);
  console.log(`APP_KEY: ${appKey === null ? '(not set: X-App-Key gate is inert)' : '(set, value never printed)'}`);
  console.log(`mode: ${options.live ? `LIVE (${liveModels(options.include9b).length} billed call(s))` : 'safe (no inference)'}`);

  let passed = true;
  passed = (await checkHealth(base, origin, appKey !== null)) && passed;
  passed = (await checkPreflight(base, origin)) && passed;
  passed = (await checkInvalidInput(base, origin, appKey)) && passed;
  if (options.live) passed = (await runLive(base, origin, appKey, options.include9b)) && passed;

  const clean = summarize();
  return clean && passed ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`error ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    process.exit(1);
  },
);
