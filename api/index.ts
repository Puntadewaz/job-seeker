// Entry Vercel (Express sebagai Vercel Function). Tidak memanggil listen();
// Vercel memanggil app ini per request. Lihat README bagian "Deploy ke Vercel".
//
// Di Vercel, konfigurasi dibaca dari Environment Variables dashboard. loadConfig gagal cepat
// bila variabel wajib (Upstash, Turnstile, IP_HASH_SECRET, provider LLM) belum diisi.
// Tidak ada SQLite di Vercel: kuota dan event disimpan di Upstash Redis.
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createLlmProvider } from '../src/llm/factory.js';
import { createStore } from '../src/services/create-store.js';

const config = loadConfig();
const store = createStore(config);
const llm = createLlmProvider(config);

export default createApp({ config, store, llm });
