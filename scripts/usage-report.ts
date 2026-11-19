/**
 * Ringkasan uji pasar dari DATA_DIR/app.db (hanya penyimpanan lokal SQLite; di Vercel data ada di Upstash).: jumlah event dan rata-rata token per CV.
 * Estimasi biaya memakai harga per 1 juta token dari env (dicek ulang ke harga resmi).
 *   LLM_PRICE_IN_PER_MTOK, LLM_PRICE_OUT_PER_MTOK (opsional, USD)
 */
import { loadConfig } from '../src/config.js';
import { loadDotEnv } from '../src/env.js';
import { openSqliteStore } from '../src/services/store.js';

loadDotEnv();
const config = loadConfig();
const store = openSqliteStore(config.dataDir);
try {
  const usage = await store.usageSummary();
  // Nilai kosong harus dianggap belum diisi (Number('') === 0 akan menghasilkan biaya nol palsu).
  const priceIn = priceFromEnv('LLM_PRICE_IN_PER_MTOK');
  const priceOut = priceFromEnv('LLM_PRICE_OUT_PER_MTOK');

  console.log('== Analisis');
  console.log(`  sukses         : ${usage.analysesOk}`);
  console.log(`  gagal          : ${usage.analysesError}`);
  console.log(`  rata-rata in   : ${usage.avgTokensIn.toFixed(0)} token`);
  console.log(`  rata-rata out  : ${usage.avgTokensOut.toFixed(0)} token`);
  if (Number.isFinite(priceIn) && Number.isFinite(priceOut)) {
    const perCv = (usage.avgTokensIn * priceIn + usage.avgTokensOut * priceOut) / 1_000_000;
    console.log(`  est. biaya/CV  : USD ${perCv.toFixed(5)}`);
  } else {
    console.log('  est. biaya/CV  : (set LLM_PRICE_IN_PER_MTOK dan LLM_PRICE_OUT_PER_MTOK)');
  }

  console.log('== Event');
  for (const row of await store.eventCounts()) {
    console.log(`  ${row.name.padEnd(20)} ${row.count}`);
  }
} finally {
  await store.close();
}

function priceFromEnv(name: string): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return NaN;
  return Number(raw);
}
