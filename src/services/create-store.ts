import type { AppConfig } from '../config.js';
import { createRedisStore, UpstashClient } from './redis-store.js';
import { openSqliteStore, type Store } from './store.js';

/** Pilih penyimpanan sesuai konfigurasi: Redis bila diset (wajib di Vercel), selain itu SQLite lokal. */
export function createStore(config: AppConfig): Store {
  if (config.storage.kind === 'redis') {
    return createRedisStore(new UpstashClient(config.storage.url, config.storage.token));
  }
  return openSqliteStore(config.dataDir);
}
