/* Frontend MVP. Tanpa framework dan tanpa innerHTML untuk konten dari AI:
 * semua teks dimasukkan lewat textContent (cegah XSS). */
(() => {
  'use strict';

  const MAX_BYTES = 2 * 1024 * 1024;
  const ALLOWED_EXT = ['.pdf', '.docx'];
  const SECTION_LABELS = {
    evaluation: 'Evaluasi CV',
    roles: 'Rekomendasi role',
    certification: 'Sertifikasi',
    salary_growth: 'Cara naik gaji',
    salary_estimate: 'Estimasi gaji',
  };
  const VERDICT = {
    sudah_baik: { text: 'Sudah baik', cls: '' },
    perlu_perbaikan: { text: 'Perlu perbaikan', cls: 'badge-warn' },
    perlu_perbaikan_besar: { text: 'Perlu perbaikan besar', cls: 'badge-warn' },
  };
  // Pemetaan kode error backend → pesan manusiawi (frontend tidak parsing string backend).
  const ERROR_MESSAGES = {
    CONSENT_REQUIRED: 'Centang persetujuan pemrosesan data untuk melanjutkan.',
    FILE_MISSING: 'Pilih file CV terlebih dahulu.',
    FILE_TYPE_UNSUPPORTED: 'Format tidak didukung. Gunakan PDF atau DOCX (bukan DOC lama).',
    FILE_TOO_LARGE: 'Ukuran file terlalu besar. Maksimal 2 MB.',
    PDF_TOO_MANY_PAGES: 'CV terlalu panjang. Maksimal 3 halaman.',
    CV_UNREADABLE: 'Teks CV tidak terbaca. Pastikan file bukan hasil scan gambar.',
    CAPTCHA_REQUIRED: 'Verifikasi keamanan gagal. Selesaikan verifikasi lalu coba lagi.',
    QUOTA_EXCEEDED: 'Kuota analisis sudah habis untuk saat ini. Silakan coba lagi nanti.',
    RATE_LIMITED: 'Terlalu banyak permintaan dalam waktu singkat. Tunggu sebentar lalu coba lagi.',
    SERVICE_UNAVAILABLE: 'Layanan sedang tidak tersedia. Silakan coba beberapa saat lagi.',
    LLM_UNAVAILABLE: 'Analisis belum tersedia saat ini. Silakan coba beberapa saat lagi.',
    LLM_OUTPUT_INVALID: 'Hasil analisis tidak dapat diproses. Silakan coba lagi.',
    VALIDATION_FAILED: 'Ada data yang tidak valid. Periksa kembali lalu coba lagi.',
    NOT_FOUND: 'Data tidak ditemukan.',
  };
  const FALLBACK_ERROR = 'Terjadi kesalahan. Silakan coba lagi.';
  const NETWORK_ERROR = 'Koneksi terputus atau server tidak merespons. Periksa jaringan lalu coba lagi.';

  const idr = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 });

  const $ = (id) => document.getElementById(id);
  const els = {
    form: $('upload-form'),
    file: $('cv-file'),
    fileError: $('cv-file-error'),
    consent: $('consent'),
    submit: $('submit-btn'),
    status: $('status'),
    error: $('error'),
    results: $('results'),
    reset: $('reset-btn'),
    followup: $('followup-form'),
    followupThanks: $('followup-thanks'),
    interviewGroup: $('interview-group'),
    truncatedNotice: $('cv-truncated-notice'),
    turnstileBox: $('turnstile-box'),
  };

  let analysisId = null;
  let busy = false;

  // ---------- Helpers ----------

  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else node.setAttribute(key, String(value));
    }
    for (const child of [].concat(children)) {
      if (child) node.append(child);
    }
    return node;
  }

  function setList(listEl, items) {
    listEl.replaceChildren(...items.map((text) => el('li', { text })));
  }

  function showError(message) {
    els.error.textContent = message;
    els.error.hidden = false;
  }

  function clearError() {
    els.error.textContent = '';
    els.error.hidden = true;
  }

  function setStatus(message) {
    if (!message) {
      els.status.hidden = true;
      els.status.textContent = '';
      return;
    }
    els.status.textContent = message;
    els.status.hidden = false;
  }

  function setBusy(value) {
    busy = value;
    els.submit.disabled = value || !isFormReady();
    els.submit.textContent = value ? 'Menganalisis…' : 'Analisis CV';
    els.file.disabled = value;
    els.consent.disabled = value;
  }

  function isFormReady() {
    const hasFile = Boolean(els.file.files && els.file.files[0]);
    return hasFile && els.fileError.hidden && els.consent.checked && captchaSatisfied();
  }

  function refreshSubmit() {
    els.submit.disabled = busy || !isFormReady();
  }

  /** Kirim event ke backend. Gagal kirim event tidak boleh mengganggu pengguna. */
  function track(payload) {
    fetch('/api/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => undefined);
  }

  // ---------- Validasi file (UX; server tetap otoritatif) ----------

  function validateFile(file) {
    if (!file) return 'Pilih file CV terlebih dahulu.';
    const name = file.name.toLowerCase();
    if (!ALLOWED_EXT.some((ext) => name.endsWith(ext))) {
      return 'Format tidak didukung. Gunakan PDF atau DOCX (bukan DOC lama).';
    }
    if (file.size > MAX_BYTES) return 'Ukuran file terlalu besar. Maksimal 2 MB.';
    return '';
  }

  els.file.addEventListener('change', () => {
    const file = els.file.files && els.file.files[0];
    const message = file ? validateFile(file) : '';
    els.fileError.textContent = message;
    els.fileError.hidden = !message;
    refreshSubmit();
  });

  els.consent.addEventListener('change', refreshSubmit);

  // ---------- Captcha (Cloudflare Turnstile) ----------
  // Server menentukan apakah captcha aktif lewat GET /api/config. Bila aktif tetapi gagal dimuat,
  // formulir tetap terkunci (fail-closed); server juga menolak permintaan tanpa token valid.
  const captcha = { required: false, ready: false, token: null, widgetId: null };

  function captchaSatisfied() {
    return !captcha.required || (captcha.ready && Boolean(captcha.token));
  }

  function renderTurnstile(siteKey) {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = () => {
      captcha.widgetId = window.turnstile.render('#turnstile-widget', {
        sitekey: siteKey,
        callback: (token) => {
          captcha.token = token;
          refreshSubmit();
        },
        'expired-callback': () => {
          captcha.token = null;
          refreshSubmit();
        },
        'error-callback': () => {
          captcha.token = null;
          refreshSubmit();
        },
      });
      captcha.ready = true;
      refreshSubmit();
    };
    script.onerror = () => {
      captcha.ready = false;
      showError('Verifikasi keamanan tidak dapat dimuat. Periksa koneksi, matikan pemblokir iklan, lalu muat ulang halaman.');
      refreshSubmit();
    };
    document.head.append(script);
  }

  function resetCaptcha() {
    captcha.token = null;
    // Token Turnstile hanya sekali pakai: setiap percobaan butuh verifikasi baru.
    if (captcha.required && captcha.ready && captcha.widgetId !== null && window.turnstile) {
      window.turnstile.reset(captcha.widgetId);
    }
  }

  async function initCaptcha() {
    try {
      const res = await fetch('/api/config', { headers: { accept: 'application/json' } });
      const json = await res.json();
      const siteKey = json && json.success === true && json.data ? json.data.turnstileSiteKey : null;
      if (siteKey) {
        captcha.required = true;
        els.turnstileBox.hidden = false;
        renderTurnstile(siteKey);
      }
    } catch {
      // Konfigurasi tidak terbaca: anggap captcha wajib dan kunci formulir (fail-closed).
      captcha.required = true;
      showError(NETWORK_ERROR);
    }
    refreshSubmit();
  }

  initCaptcha();

  // ---------- Submit ----------

  els.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    clearError();

    const file = els.file.files && els.file.files[0];
    const fileProblem = validateFile(file);
    if (fileProblem) {
      els.fileError.textContent = fileProblem;
      els.fileError.hidden = false;
      els.file.focus();
      return;
    }
    if (!els.consent.checked) {
      showError(ERROR_MESSAGES.CONSENT_REQUIRED);
      els.consent.focus();
      return;
    }

    const body = new FormData();
    body.append('cv', file);
    body.append('consent', 'true');
    if (captcha.required) body.append('captchaToken', captcha.token);

    setBusy(true);
    els.results.hidden = true;
    setStatus('Menganalisis CV… ini bisa memakan waktu beberapa puluh detik.');

    try {
      const res = await fetch('/api/analyses', {
        method: 'POST',
        body,
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(120_000),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json || json.success !== true) {
        const code = json && json.code;
        showError(ERROR_MESSAGES[code] || (json && json.message) || FALLBACK_ERROR);
        return;
      }
      analysisId = json.data.analysisId;
      renderResults(json.data);
      track({ name: 'result_viewed', analysisId });
    } catch (err) {
      showError(err && err.name === 'TimeoutError' ? 'Analisis memakan waktu terlalu lama. Silakan coba lagi.' : NETWORK_ERROR);
    } finally {
      setStatus('');
      setBusy(false);
      resetCaptcha();
      refreshSubmit();
    }
  });

  // ---------- Render hasil ----------

  function renderResults(data) {
    const { evaluation, roles, certification, salaryGrowth, salaryEstimate } = data;

    els.truncatedNotice.hidden = !(data.cv && data.cv.truncated);

    const verdict = VERDICT[evaluation.verdict] || { text: evaluation.verdict, cls: '' };
    $('verdict').textContent = verdict.text;
    $('verdict').className = `badge ${verdict.cls}`.trim();
    $('evaluation-summary').textContent = evaluation.summary;
    setList($('strengths'), evaluation.strengths);
    setList($('weaknesses'), evaluation.weaknesses);

    $('roles').replaceChildren(...roles.map(renderRole));

    $('certification-answer').textContent = certification.needed
      ? `Ya, disarankan. ${certification.reason}`
      : `Tidak wajib. ${certification.reason}`;
    setList(
      $('certification-suggestions'),
      certification.suggestions.map((s) => `${s.name}: ${s.why}`),
    );

    setList($('salary-tips'), salaryGrowth.tips);

    $('salary-range').textContent = `${idr.format(salaryEstimate.min)} – ${idr.format(salaryEstimate.max)} / bulan`;
    $('salary-basis').textContent = `Untuk peran ${salaryEstimate.roleTitle}. ${salaryEstimate.basis}`;

    for (const node of document.querySelectorAll('.rating')) {
      node.replaceChildren(...buildRatingControls(node.dataset.section));
    }

    els.followup.reset();
    els.followup.hidden = false;
    els.interviewGroup.disabled = true;
    els.followup.querySelector('button[type="submit"]').disabled = true;
    els.followupThanks.hidden = true;

    els.results.hidden = false;
    els.results.focus();
  }

  function renderRole(role) {
    const fitLabel = { tinggi: 'Kecocokan tinggi', sedang: 'Kecocokan sedang', rendah: 'Kecocokan rendah' }[role.fit] || role.fit;
    return el('div', { class: 'role' }, [
      el('p', { class: 'role-title', text: role.title }),
      el('p', { class: 'hint', text: fitLabel }),
      el('p', { class: 'body', text: role.reason }),
      el(
        'div',
        { class: 'links' },
        role.jobLinks.map((link) =>
          el('a', {
            class: 'link',
            href: link.href,
            target: '_blank',
            rel: 'noopener noreferrer',
            text: `Cari di ${link.label}`,
            'aria-label': `Cari ${role.title} di ${link.label} (buka di tab baru)`,
          }),
        ),
      ),
    ]);
  }

  function buildRatingControls(section) {
    const label = el('span', { class: 'rating-label', text: 'Bagian ini membantu?' });
    const up = el('button', { type: 'button', 'aria-pressed': 'false', 'data-rating': 'up', 'aria-label': `${SECTION_LABELS[section]}: membantu` }, [
      el('span', { 'aria-hidden': 'true', text: '👍' }),
    ]);
    const down = el('button', { type: 'button', 'aria-pressed': 'false', 'data-rating': 'down', 'aria-label': `${SECTION_LABELS[section]}: kurang membantu` }, [
      el('span', { 'aria-hidden': 'true', text: '👎' }),
    ]);

    const onRate = (rating) => () => {
      up.disabled = true;
      down.disabled = true;
      (rating === 'up' ? up : down).setAttribute('aria-pressed', 'true');
      track({ name: 'section_rated', analysisId, section, rating });
      thanks.textContent = 'Terima kasih atas masukan Anda.';
    };
    up.addEventListener('click', onRate('up'));
    down.addEventListener('click', onRate('down'));

    const thanks = el('span', { class: 'rating-thanks', role: 'status' });
    return [label, up, down, thanks];
  }

  // ---------- Follow-up ----------

  els.followup.addEventListener('change', (event) => {
    const target = event.target;
    if (target.name === 'applied') {
      const applied = els.followup.querySelector('input[name="applied"]:checked');
      els.interviewGroup.disabled = !applied || applied.value !== 'yes';
      if (els.interviewGroup.disabled) {
        els.followup.querySelectorAll('input[name="interviewed"]').forEach((i) => { i.checked = false; });
      }
    }
    const applied = els.followup.querySelector('input[name="applied"]:checked');
    els.followup.querySelector('button[type="submit"]').disabled = !applied;
  });

  els.followup.addEventListener('submit', (event) => {
    event.preventDefault();
    const applied = els.followup.querySelector('input[name="applied"]:checked');
    if (!applied || !analysisId) return;
    const interviewed = els.followup.querySelector('input[name="interviewed"]:checked');
    track({
      name: 'followup_submitted',
      analysisId,
      applied: applied.value === 'yes',
      interviewed: applied.value === 'yes' && interviewed ? interviewed.value === 'yes' : null,
    });
    els.followup.hidden = true;
    els.followupThanks.hidden = false;
    els.followupThanks.focus?.();
  });

  // ---------- Reset ----------

  els.reset.addEventListener('click', () => {
    els.results.hidden = true;
    els.form.reset();
    clearError();
    els.fileError.hidden = true;
    els.fileError.textContent = '';
    els.followup.hidden = false;
    analysisId = null;
    refreshSubmit();
    els.file.focus();
  });
})();
