/** Jawaban tetap yang valid terhadap AnalysisOutputSchema. Hanya untuk tes dan demo. */
export const STUB_RESPONSE = JSON.stringify({
  evaluation: {
    verdict: 'perlu_perbaikan',
    summary: 'CV sudah jelas strukturnya, tetapi pencapaian belum terukur.',
    strengths: ['Struktur CV rapi dan mudah dibaca.', 'Ada pengalaman relevan.'],
    weaknesses: ['Pencapaian belum memakai angka.', 'Ringkasan terlalu umum.'],
  },
  roles: [
    { title: 'Data Analyst', reason: 'Sesuai dengan pengalaman analisis data.', fit: 'tinggi' },
    { title: 'Business Analyst', reason: 'Peluang lanjutan dari pengalaman yang ada.', fit: 'sedang' },
  ],
  certification: {
    needed: false,
    reason: 'Pengalaman sudah cukup kuat untuk posisi yang disarankan.',
    suggestions: [],
  },
  salaryGrowth: {
    tips: ['Tulis pencapaian dengan angka.', 'Ajukan kenaikan dengan data dampak kerja.'],
  },
  salaryEstimate: {
    roleTitle: 'Data Analyst',
    currency: 'IDR',
    period: 'bulan',
    min: 8000000,
    max: 12000000,
    basis: 'Perkiraan kasar berdasarkan lama pengalaman dan peran.',
  },
});
