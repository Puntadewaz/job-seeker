import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAiCompatibleProvider } from '../src/llm/openai-compatible.js';
import { LlmError } from '../src/llm/types.js';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function mockFetch(body: unknown, status = 200): { calls: Array<{ url: string; init: RequestInit }> } {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls };
}

const REQ = { system: 'sistem JSON', user: 'cv', maxOutputTokens: 800, timeoutMs: 5000 };

describe('createOpenAiCompatibleProvider (dipakai DeepSeek)', () => {
  test('mengirim request chat/completions dengan kunci, batas token, dan JSON mode', async () => {
    const { calls } = mockFetch({
      choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 120, completion_tokens: 40 },
    });
    const llm = createOpenAiCompatibleProvider({
      name: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-v4-pro',
      apiKey: 'sk-secret',
    });
    const res = await llm.complete(REQ);

    assert.equal(llm.name, 'deepseek');
    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.equal(call.url, 'https://api.deepseek.com/chat/completions');
    const headers = call.init.headers as Record<string, string>;
    assert.equal(headers.authorization, 'Bearer sk-secret');
    const body = JSON.parse(String(call.init.body));
    assert.equal(body.model, 'deepseek-v4-pro');
    assert.equal(body.max_tokens, 800);
    assert.deepEqual(body.response_format, { type: 'json_object' });
    assert.equal(res.tokensIn, 120);
    assert.equal(res.tokensOut, 40);
  });

  test('finish_reason "length" ditolak sebagai bad_response (JSON terpotong)', async () => {
    mockFetch({
      choices: [{ message: { content: '{"evaluation": {' }, finish_reason: 'length' }],
      usage: { prompt_tokens: 10, completion_tokens: 800 },
    });
    const llm = createOpenAiCompatibleProvider({ baseUrl: 'https://api.deepseek.com', model: 'm', apiKey: 'k' });
    await assert.rejects(llm.complete(REQ), (err: unknown) => {
      assert.ok(err instanceof LlmError);
      assert.equal(err.kind, 'bad_response');
      return true;
    });
  });

  test('HTTP error dari penyedia menjadi upstream tanpa membocorkan body', async () => {
    mockFetch({ error: { message: 'Insufficient balance for account 12345' } }, 402);
    const llm = createOpenAiCompatibleProvider({ baseUrl: 'https://api.deepseek.com', model: 'm', apiKey: 'k' });
    await assert.rejects(llm.complete(REQ), (err: unknown) => {
      assert.ok(err instanceof LlmError);
      assert.equal(err.kind, 'upstream');
      assert.doesNotMatch(err.message, /12345|Insufficient/);
      assert.match(err.message, /HTTP 402/);
      return true;
    });
  });
});
