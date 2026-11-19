/**
 * Link lowongan dibuat oleh KODE sebagai URL pencarian (tanpa API, tanpa AI).
 * Pola URL ini perlu diverifikasi manual saat setup dan bisa berubah sewaktu-waktu
 * oleh penyedia; ubah di sini saja bila perlu.
 */
export const DESTINATIONS = ['jobstreet', 'glints', 'linkedin'] as const;
export type Destination = (typeof DESTINATIONS)[number];

export const DESTINATION_LABELS: Record<Destination, string> = {
  jobstreet: 'Jobstreet',
  glints: 'Glints',
  linkedin: 'LinkedIn',
};

const BUILDERS: Record<Destination, (role: string) => string> = {
  jobstreet: (role) => {
    const slug = role.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return `https://www.jobstreet.co.id/id/job-search/${encodeURIComponent(slug)}-jobs/`;
  },
  glints: (role) =>
    `https://glints.com/id/opportunities/jobs/explore?keyword=${encodeURIComponent(role)}`,
  linkedin: (role) =>
    `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(role)}&location=Indonesia`,
};

export function isDestination(value: string): value is Destination {
  return (DESTINATIONS as readonly string[]).includes(value);
}

/** Bersihkan input role: buang karakter kontrol, rapikan spasi, batasi panjang. */
export function sanitizeRole(input: string): string {
  return input
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

export function buildSearchUrl(destination: Destination, role: string): string {
  return BUILDERS[destination](role);
}
