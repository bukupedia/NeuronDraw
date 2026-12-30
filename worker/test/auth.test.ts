import { describe, expect, it } from 'vitest';
import { appKeyStatus, constantTimeEqual } from '../src/auth';

describe('constant-time comparison', () => {
  it('matches identical secrets', async () => {
    await expect(constantTimeEqual('correct-horse', 'correct-horse')).resolves.toBe(true);
  });

  it('rejects different secrets of the same length', async () => {
    await expect(constantTimeEqual('correct-horse', 'correct-horsf')).resolves.toBe(false);
  });

  it('rejects secrets that differ in length', async () => {
    await expect(constantTimeEqual('short', 'a-much-longer-secret')).resolves.toBe(false);
    await expect(constantTimeEqual('', 'x')).resolves.toBe(false);
  });

  it('compares digests, so an empty pair only matches itself', async () => {
    await expect(constantTimeEqual('', '')).resolves.toBe(true);
  });
});

describe('X-App-Key gate status', () => {
  function request(headers: Record<string, string> = {}): Request {
    return new Request('https://api.neuron.test/api/generate', { method: 'POST', headers });
  }

  it('is disabled when no secret is configured', async () => {
    await expect(appKeyStatus(request(), undefined)).resolves.toBe('disabled');
    await expect(appKeyStatus(request(), '')).resolves.toBe('disabled');
  });

  it('reports a missing header', async () => {
    await expect(appKeyStatus(request(), 'secret')).resolves.toBe('missing');
  });

  it('reports an invalid header', async () => {
    await expect(appKeyStatus(request({ 'x-app-key': 'wrong' }), 'secret')).resolves.toBe('invalid');
  });

  it('accepts the matching header', async () => {
    await expect(appKeyStatus(request({ 'x-app-key': 'secret' }), 'secret')).resolves.toBe('ok');
  });
});
