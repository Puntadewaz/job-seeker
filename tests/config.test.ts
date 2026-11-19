import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

describe('loadConfig: penyedia DeepSeek (default)', () => {
  test('default provider deepseek dengan model dan base URL resmi', () => {
    const cfg = loadConfig({ DEEPSEEK_API_KEY: 'sk-test', DATA_DIR: '/tmp/x' });
    assert.equal(cfg.llm.provider, 'deepseek');
    assert.equal(cfg.llm.model, 'deepseek-v4-pro');
    assert.equal(cfg.llm.baseUrl, 'https://api.deepseek.com');
    assert.equal(cfg.llm.apiKey, 'sk-test');
  });

  test('menolak start tanpa DEEPSEEK_API_KEY, dan pesan tidak memuat nilai rahasia', () => {
    assert.throws(() => loadConfig({ DATA_DIR: '/tmp/x' }), (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /DEEPSEEK_API_KEY wajib diisi/);
      return true;
    });
  });

  test('nilai kosong (hasil salin .env.example) dianggap belum diisi', () => {
    const cfg = loadConfig({ DEEPSEEK_API_KEY: 'sk-test', LLM_MODEL: '', LLM_BASE_URL: '' });
    assert.equal(cfg.llm.model, 'deepseek-v4-pro');
    assert.equal(cfg.llm.baseUrl, 'https://api.deepseek.com');
  });

  test('LLM_MODEL dan base URL bisa diganti lewat env (swappable)', () => {
    const cfg = loadConfig({
      DEEPSEEK_API_KEY: 'sk-test',
      LLM_MODEL: 'deepseek-v4-pro',
      LLM_BASE_URL: 'https://gateway.example.com/',
    });
    assert.equal(cfg.llm.model, 'deepseek-v4-pro');
    assert.equal(cfg.llm.baseUrl, 'https://gateway.example.com');
  });
});

describe('loadConfig: provider lain tetap berfungsi', () => {
  test('ollama wajib LLM_MODEL', () => {
    assert.throws(() => loadConfig({ LLM_PROVIDER: 'ollama' }), /LLM_MODEL wajib diisi untuk LLM_PROVIDER=ollama/);
  });

  test('stub tidak butuh kunci apa pun', () => {
    const cfg = loadConfig({ LLM_PROVIDER: 'stub' });
    assert.equal(cfg.llm.provider, 'stub');
    assert.equal(cfg.llm.apiKey, undefined);
  });
});
