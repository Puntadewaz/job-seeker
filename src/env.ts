import { existsSync } from 'node:fs';

/**
 * Muat `.env` dari working directory bila ada (Node 24: process.loadEnvFile).
 * Variabel yang sudah ada di environment tidak ditimpa, sehingga env dari shell
 * tetap menang. Dipanggil sebelum loadConfig.
 */
export function loadDotEnv(path = '.env'): void {
  if (existsSync(path)) process.loadEnvFile(path);
}
