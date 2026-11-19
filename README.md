# job-seeker — Analisis CV (MVP)

Unggah CV (PDF/DOCX) → dapatkan evaluasi jujur, rekomendasi role, saran sertifikasi,
cara naik gaji, dan perkiraan gaji. Provider AI default adalah **DeepSeek API**;
provider lain (Ollama lokal, endpoint OpenAI-compatible) bisa dipilih lewat env.

> **Privasi.** Aplikasi ini tidak menyimpan isi CV. Namun teks CV **dikirim ke DeepSeek**
> (penyedia di luar negeri) untuk dianalisis. Pengguna diminta menyetujui hal itu di
> halaman upload. Kebijakan retensi data DeepSeek berlaku di sisi mereka dan harus
> dicek sebelum publish.

## Prasyarat

- Node.js 24 atau lebih baru (memakai `node:sqlite` dan `process.loadEnvFile`).
- Kunci API DeepSeek (https://platform.deepseek.com).

## Menjalankan

```bash
npm install
cp .env.example .env        # lalu isi DEEPSEEK_API_KEY dengan kunci Anda sendiri
npm start                   # http://127.0.0.1:3000
```

Di `.env`, minimal:

```env
LLM_PROVIDER=deepseek
DEEPSEEK_API_KEY=<kunci-anda>
```

- `.env` dibaca otomatis saat startup. Variabel yang sudah ada di shell tetap menang.
- Kunci hanya boleh berasal dari environment. Jangan menaruhnya di kode, komentar,
  issue, atau commit. `.env` sudah di-ignore git.
- Tanpa `DEEPSEEK_API_KEY`, server menolak start dan menjelaskan variabel yang kurang.

Tanpa LLM sungguhan (demo UI dan tes), pakai provider `stub`. Jawabannya tetap dan
tidak memanggil jaringan:

```bash
LLM_PROVIDER=stub npm start
```

## Perintah

| Perintah | Fungsi |
| --- | --- |
| `npm start` | Jalankan server |
| `npm run dev` | Jalankan dengan auto-reload |
| `npm run typecheck` | Pemeriksaan tipe (strict) |
| `npm test` | Unit + integrasi API (provider stub, `fetch` palsu, 5 CV contoh di `tests/fixtures/cv/`) |
| `npm run report` | Ringkasan penggunaan: jumlah analisis, rata-rata token, event, estimasi biaya |

Estimasi biaya di `npm run report` butuh `LLM_PRICE_IN_PER_MTOK` dan
`LLM_PRICE_OUT_PER_MTOK` (USD per 1 juta token). Nilainya sengaja kosong di
`.env.example`; isi dari harga resmi DeepSeek yang berlaku.

## Konfigurasi

Lihat `.env.example` untuk daftar lengkap. Ringkasan:

- **LLM** — `LLM_PROVIDER` (`deepseek` default | `ollama` | `openai-compatible` | `stub`),
  `DEEPSEEK_API_KEY` (wajib untuk deepseek), `LLM_MODEL` (default `deepseek-v4-pro`),
  `LLM_BASE_URL` (default `https://api.deepseek.com`), `LLM_TIMEOUT_MS`,
  `LLM_MAX_OUTPUT_TOKENS` (batas `max_tokens` output, membatasi biaya per CV).
- **Batas CV** — `CV_MAX_PAGES` (3, berlaku untuk PDF), `CV_MAX_CHARS` (12000; teks yang
  lebih panjang dipotong dan respons memberi `cv.truncated: true`, UI menampilkan peringatan),
  `CV_MAX_UPLOAD_BYTES` (2 MB).
- **Kuota** — `QUOTA_GLOBAL_DAILY` (200/hari, semua IP), `QUOTA_PER_IP_DAILY` (3/hari/IP).
  Analisis yang gagal mengembalikan kuota. Reset harian mengikuti zona Asia/Jakarta.
  IP disimpan sebagai hash keyed; secret dibuat otomatis di `DATA_DIR`.

## Struktur

```
src/
  server.ts            entrypoint (muat .env, listen, graceful shutdown)
  env.ts               pemuatan .env (process.loadEnvFile, tidak menimpa env shell)
  app.ts               wiring Express, header keamanan (CSP, nosniff, frame DENY)
  config.ts            baca & validasi env (zod), fail-fast, nilai kosong = belum diisi
  routes/              analyses (upload + analisis), events (instrumentasi), go (klik keluar)
  services/            analysis, cv-extract, quota, store (SQLite), analytics, job-links, captcha
  llm/                 provider swappable: deepseek (OpenAI-compatible), ollama, openai-compatible, stub
  http/                envelope sukses/error, kode error machine-readable
public/                frontend statis (HTML/CSS/JS, tanpa build step, tanpa innerHTML untuk konten AI)
tests/                 unit + integrasi API + fixture CV
scripts/usage-report.ts
```

Data (`DATA_DIR`, default `./data`) berisi `app.db` (SQLite: event, usage token, kuota)
dan `ip-hash.key` (secret untuk hash IP, mode 0600). Folder ini di-ignore git.
Isi CV tidak pernah ditulis ke sana.

## API singkat

Semua respons memakai envelope `{ success, message, data | code/errors, requestId }`.

| Method | Path | Keterangan |
| --- | --- | --- |
| GET | `/api/health` | Status server dan provider/model LLM aktif |
| POST | `/api/analyses` | multipart: `cv` (file), `consent=true`. Menghasilkan `analysisId`, `cv` (`truncated`, `pages`), dan hasil |
| POST | `/api/events` | Event dari klien: `result_viewed`, `section_rated`, `followup_submitted` (body maks 2 KB) |
| GET | `/go/:destination?role=...&analysisId=...` | Catat klik keluar lalu redirect. `destination`: `jobstreet`, `glints`, `linkedin` |

Kode error yang dikenali frontend: `CONSENT_REQUIRED`, `FILE_MISSING`,
`FILE_TYPE_UNSUPPORTED`, `FILE_TOO_LARGE`, `PDF_TOO_MANY_PAGES`, `CV_UNREADABLE`,
`CAPTCHA_REQUIRED`, `QUOTA_EXCEEDED`, `LLM_UNAVAILABLE`, `LLM_OUTPUT_INVALID`,
`VALIDATION_FAILED`, `NOT_FOUND`.

## Instrumentasi (untuk uji pasar)

- Server: `cv_uploaded`, `analysis_failed` (event); token in/out per analisis (sukses dan
  gagal) dicatat di tabel usage, dibaca oleh `npm run report`.
- Klien: `result_viewed`, `section_rated` (👍/👎 per bagian), `outbound_click`
  (per tujuan), `followup_submitted` (sudah apply / dipanggil interview).

## Keterbatasan (MVP)

- **Kualitas analisis belum diuji dengan DeepSeek.** Tes otomatis memakai provider
  `stub` dan `fetch` palsu; ini menguji alur, validasi, kuota, dan penanganan error,
  bukan mutu penilaian. Uji mutu: jalankan 5 CV contoh dengan kunci sungguhan.
- **Model: `deepseek-v4-pro`** (dipilih pemilik produk, dan dipakai untuk uji 5 CV). Ini
  default di kode, `.env.example`, dan README. Ganti lewat `LLM_MODEL` bila perlu.
- **Biaya belum dihitung dari harga resmi.** Token dicatat untuk analisis sukses dan
  untuk error yang dikenali. Pada keluaran model yang tidak valid, token yang sudah
  ditagih belum ikut tercatat.
- CAPTCHA masih berupa slot (`noopCaptcha`); belum ada verifikasi sungguhan.
- Batas halaman hanya berlaku untuk PDF. DOCX tidak punya jumlah halaman yang bisa dihitung
  secara andal, sehingga batasnya dijaga oleh `CV_MAX_CHARS` dan `CV_MAX_UPLOAD_BYTES`
  (diterima sebagai keterbatasan MVP oleh pemilik produk).
- Kuota disimpan lokal di SQLite; belum cocok untuk banyak instance. Di balik reverse
  proxy, atur `trust proxy` sebelum publish, jika tidak semua pengguna berbagi satu IP.
- Estimasi gaji adalah perkiraan kasar dari model, bukan data pasar terverifikasi.
- Hasil AI bukan jaminan dan bukan nasihat profesional.
