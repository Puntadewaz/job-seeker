import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';

export const FIXTURE_DIR = fileURLToPath(new URL('./fixtures/cv/', import.meta.url));

export function fixturePath(name: string): string {
  return join(FIXTURE_DIR, name);
}

export function readFixture(name: string): Promise<Buffer> {
  return readFile(fixturePath(name));
}

export function tempDir(prefix = 'jobseeker-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** Gabungkan isi file database (termasuk WAL) untuk memeriksa apa yang tersimpan. */
export function dbBytes(dataDir: string): string {
  const parts: string[] = [];
  for (const f of ['app.db', 'app.db-wal']) {
    const p = join(dataDir, f);
    if (existsSync(p)) parts.push(readFileSync(p).toString('latin1'));
  }
  return parts.join('\n');
}
