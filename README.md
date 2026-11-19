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

## Menjalankan (lokal)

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
  issue, atau commit. `.env` sudah di-ignore git dan tidak pernah ter-upload ke Vercel
  (`.vercelignore`).
- Tanpa `DEEPSEEK_API_KEY`, server menolak start dan menjelaskan variabel yang kurang.
- Lokal, captcha dan Redis boleh dikosongkan: captcha dimatikan (dicatat saat start) dan
  kuota disimpan di SQLite `DATA_DIR`.

Tanpa LLM sungguhan (demo UI dan tes), pakai provider `stub`. Jawabannya tetap dan
tidak memanggil jaringan:

```bash
LLM_PROVIDER=stub npm start
```

## Deploy ke Vercel

Entry Vercel ada di `api/index.ts` (Express sebagai Vercel Function). `vercel.json` mengarahkan
semua path ke function itu, dan `public/` ikut di-bundle. `.vercelignore` memastikan `.env*`,
`data/`, `tests/`, dan `scripts/` tidak ikut ter-upload.

Di Vercel, aplikasi **gagal start** (fail-fast) bila variabel wajib belum diisi. Ini disengaja:
lebih baik tidak online daripada online tanpa captcha, tanpa penyimpanan kuota, atau tanpa
pembatasan IP.

**Langkah A — siapkan kode.** Vercel meng-import dari Git. Commit dan push repo ini dulu
(`.env` tidak ikut karena di-ignore git).

**Langkah B — import di dashboard Vercel.**

1. Add New → Project → pilih repo ini → Import.
2. Framework Preset: **Other**. Root Directory: root repo. Build Command dan Output Directory:
   **kosongkan** (tidak ada build step; `api/index.ts` dikompilasi Vercel).
3. Project Settings → Node.js Version = **24.x**.
4. Isi environment variables (Production dan Preview) sebelum deploy pertama. **Jangan** lewat file.
   - `DEEPSEEK_API_KEY` (wajib, gunakan kunci baru yang khusus untuk deployment ini)
   - `IP_HASH_SECRET` (wajib, min 32 karakter; buat dengan
     `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)
   - `UPSTASH_REDIS_REST_URL` dan `UPSTASH_REDIS_REST_TOKEN` (wajib, berdua; buat database
     Upstash Redis dan salin REST URL + token). Dipakai untuk kuota, rate limit, dan event.
   - `TURNSTILE_SITE_KEY` dan `TURNSTILE_SECRET_KEY` (wajib, berdua; widget Cloudflare Turnstile).
     Site key boleh terlihat publik, secret key tidak.
   - opsional: `LLM_MODEL`, `LLM_MAX_OUTPUT_TOKENS`, `LLM_TIMEOUT_MS`, `QUOTA_*`, `CV_*`,
     `RATE_LIMIT_PER_MINUTE`, `LLM_PRICE_*`
5. Klik Deploy. Setelah build selesai, uji di URL preview: `/api/health`, halaman utama
   (widget Turnstile tampil), upload 1 CV, dan klik tautan lowongan (`/go/...`).
6. Jika sudah lolos, promosikan ke production (Vercel dashboard → Promote, atau push ke branch
   production).
7. Di dashboard DeepSeek, pasang **spending limit** sebelum traffic publik.

**Alternatif tanpa Git:** `npx vercel login`, lalu `npx vercel` di root repo (preview) dan
`npx vercel --prod` (production). Langkah 4 tetap berlaku.

**Jika deploy gagal saat start:** pesan error menyebut nama variabel yang kurang (tanpa nilai
rahasia). Lengkapi di dashboard, lalu Redeploy.

### Checklist keamanan (status per 2026-11-19)

Setiap item sudah dicek terhadap kode dan tes. Item bertanda ☐ belum dikerjakan dan tidak
bisa diverifikasi dari repo.

- [x] API key hanya di sisi server. Tidak ada di `public/` (diperiksa dengan grep).
- [x] Rate limit per IP per menit (`RATE_LIMIT_PER_MINUTE`) dan kuota harian per IP serta
      global, disimpan atomik di Redis (Vercel) atau SQLite (lokal).
      Tes: `tests/quota.test.ts`.
- [x] Fail-closed: penyimpanan mati → 503 `SERVICE_UNAVAILABLE`, LLM tidak dipanggil,
      rate limit juga ditolak. Tes: `tests/quota.test.ts`, `tests/security.test.ts`.
- [x] Captcha Turnstile diverifikasi server-side sebelum LLM. Hanya `secret` dan `response`
      yang dikirim ke Cloudflare (IP pengguna tidak). Gagal atau tidak terjangkau = ditolak.
      Tes: `tests/security.test.ts`.
- [x] Upload: tipe ditentukan dari magic bytes (`%PDF-` atau ZIP untuk DOCX), ukuran maks
      `CV_MAX_UPLOAD_BYTES` (2 MB), PDF maks `CV_MAX_PAGES` (3). CV diproses di memori dan
      tidak ditulis ke disk atau log. Lihat `src/services/cv-extract.ts`.
- [x] Header: CSP ketat (tanpa inline script, hanya asal sendiri dan Turnstile),
      HSTS, `X-Content-Type-Options: nosniff`, `frame-ancestors 'none'`, `Referrer-Policy`,
      `Permissions-Policy`. Tes: `tests/security.test.ts`.
- [x] Output AI dirender dengan `textContent` (tidak ada `innerHTML` untuk konten AI). Output
      LLM divalidasi skema (zod) sebelum dipakai. CV dibungkus delimiter `<cv>` dan
      diperlakukan sebagai data, sebagai mitigasi prompt injection. Mitigasi ini tidak
      menghilangkan risiko sepenuhnya.
- [x] Link keluar memakai `rel="noopener noreferrer"`. `/go` hanya menerima tujuan dari
      whitelist (`jobstreet`, `glints`, `linkedin`).
- [x] Error tidak membocorkan stack trace atau detail internal (`src/http/envelope.ts`).
- [x] `npm audit` bersih: 0 vulnerabilities (prod dan dev).
- [x] Teks consent menyebut bahwa CV dikirim ke DeepSeek (server luar negeri).
- [x] Konfigurasi produksi fail-fast (Redis, Turnstile, IP_HASH_SECRET wajib di Vercel).
      Tes: `tests/security.test.ts`, `tests/vercel-entry.test.ts`.
- [ ] Preview deploy di Vercel sudah jalan dan diuji (belum dilakukan; butuh akun dan env Vercel).
- [ ] Spending limit DeepSeek sudah dipasang (tugas founder).
- [ ] Uji keamanan oleh QA (Chika).

## Perintah

| Perintah | Fungsi |
| --- | --- |
| `npm start` | Jalankan server |
| `npm run dev` | Jalankan dengan auto-reload |
| `npm run typecheck` | Pemeriksaan tipe (strict) |
| `npm test` | Unit + integrasi API (provider stub, `fetch` palsu, Redis dan Turnstile palsu, fixture CV di `tests/fixtures/cv/`) |
| `npm run report` | Ringkasan penggunaan: jumlah analisis, rata-rata token, event, estimasi biaya (lokal, SQLite) |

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
- **Kuota** — `QUOTA_GLOBAL_DAILY` (200/hari, semua IP), `QUOTA_PER_IP_DAILY` (3/hari/IP),
  `RATE_LIMIT_PER_MINUTE` (5/menit/IP). Analisis yang gagal mengembalikan kuota. Reset harian
  mengikuti zona Asia/Jakarta. IP disimpan sebagai hash keyed.
- **Penyimpanan** — Vercel: Upstash Redis (wajib). Lokal: SQLite di `DATA_DIR`.
- **Captcha** — Turnstile (wajib di Vercel; lokal boleh dimatikan).

## Struktur

```
src/
  server.ts            entrypoint lokal (muat .env, listen, graceful shutdown)
  env.ts               pemuatan .env (process.loadEnvFile, tidak menimpa env shell)
  app.ts               wiring Express, header keamanan, /api/config, trust proxy (Vercel)
  config.ts            baca & validasi env (zod), fail-fast, nilai kosong = belum diisi
  routes/              analyses (upload + analisis), events (instrumentasi), go (klik keluar)
  services/            analysis, cv-extract, quota, store (antarmuka async), create-store,
                       redis-store (Upstash REST), store SQLite, analytics, job-links, captcha
  llm/                 provider swappable: deepseek (OpenAI-compatible), ollama, openai-compatible, stub
  http/                envelope sukses/error, kode error machine-readable
api/index.ts           entry Vercel (Express sebagai function, tanpa listen)
public/                frontend statis (HTML/CSS/JS, tanpa build step, tanpa innerHTML untuk konten AI)
tests/                 unit + integrasi API + keamanan + fixture CV
scripts/usage-report.ts
```

Data lokal (`DATA_DIR`, default `./data`) berisi `app.db` (SQLite: event, usage token, kuota)
dan `ip-hash.key` (secret untuk hash IP, mode 0600). Folder ini di-ignore git.
Isi CV tidak pernah ditulis ke sana. Di Vercel tidak ada penulisan ke disk.

## API singkat

Semua respons memakai envelope `{ success, message, data | code/errors, requestId }`.

| Method | Path | Keterangan |
| --- | --- | --- |
| GET | `/api/health` | Status server dan provider/model LLM aktif |
| GET | `/api/config` | Konfigurasi publik untuk frontend (captcha on/off, site key Turnstile). Tidak pernah memuat secret |
| POST | `/api/analyses` | multipart: `cv` (file), `consent=true`, `captchaToken` (token Turnstile, wajib bila captcha aktif). Menghasilkan `analysisId`, `cv` (`truncated`, `pages`), dan hasil |
| POST | `/api/events` | Event dari klien: `result_viewed`, `section_rated`, `followup_submitted` (body maks 2 KB) |
| GET | `/go/:destination?role=...&analysisId=...` | Catat klik keluar lalu redirect. `destination`: `jobstreet`, `glints`, `linkedin` |

Kode error yang dikenali frontend: `CONSENT_REQUIRED`, `FILE_MISSING`,
`FILE_TYPE_UNSUPPORTED`, `FILE_TOO_LARGE`, `PDF_TOO_MANY_PAGES`, `CV_UNREADABLE`,
`CAPTCHA_REQUIRED`, `QUOTA_EXCEEDED`, `RATE_LIMITED`, `SERVICE_UNAVAILABLE`,
`LLM_UNAVAILABLE`, `LLM_OUTPUT_INVALID`, `VALIDATION_FAILED`, `NOT_FOUND`.

## Instrumentasi (untuk uji pasar)

- Server: `cv_uploaded`, `analysis_failed` (event); token in/out per analisis (sukses dan
  gagal) dicatat di tabel usage, dibaca oleh `npm run report`. Pencatatan setelah analisis
  sukses bersifat best-effort: kegagalan menulis analitik tidak membatalkan hasil.
- Klien: `result_viewed`, `section_rated` (👍/👎 per bagian), `outbound_click`
  (per tujuan), `followup_submitted` (sudah apply / dipanggil interview).

## Keterbatasan (MVP)

- **Kualitas analisis belum diuji dengan DeepSeek.** Tes otomatis memakai provider
  `stub` dan `fetch` palsu; ini menguji alur, validasi, kuota, dan penanganan error,
  bukan mutu penilaian. Uji mutu: jalankan 5 CV contoh dengan kunci sungguhan.
- **Deploy Vercel belum diverifikasi secara nyata.** Rute `req.url` setelah rewrite dan
  batas durasi `maxDuration` (120 detik) harus dicek di preview. Verifikasi batas itu untuk
  paket Vercel yang dipakai. Latensi DeepSeek (`deepseek-v4-pro`) pada uji lokal sekitar
  33–52 detik per CV.
- **Model: `deepseek-v4-pro`** (dipilih pemilik produk, dan dipakai untuk uji 5 CV). Ini
  default di kode, `.env.example`, dan README. Ganti lewat `LLM_MODEL` bila perlu.
- **Biaya belum dihitung dari harga resmi.** Token dicatat untuk analisis sukses dan
  untuk error yang dikenali. Pada keluaran model yang tidak valid, token yang sudah
  ditagih belum ikut tercatat.
- **Batas halaman hanya berlaku untuk PDF.** DOCX tidak punya jumlah halaman yang bisa dihitung
  secara andal, sehingga batasnya dijaga oleh `CV_MAX_CHARS` dan `CV_MAX_UPLOAD_BYTES`
  (diterima sebagai keterbatasan MVP oleh pemilik produk).
- **Mitigasi prompt injection bersifat parsial.** Isi CV tetap dikirim ke model. Yang
  dijaga adalah bentuk output (skema) dan cara render (`textContent`), bukan isi jawaban model.
- Estimasi gaji adalah perkiraan kasar dari model, bukan data pasar terverifikasi.
- Hasil AI bukan jaminan dan bukan nasihat profesional.
