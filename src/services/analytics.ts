import { z } from 'zod';

export const SECTIONS = ['evaluation', 'roles', 'certification', 'salary_growth', 'salary_estimate'] as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const AnalysisIdSchema = z.string().regex(UUID_RE, 'Format analysisId tidak valid.');

/**
 * Event yang dikirim dari klien. Event server-side (cv_uploaded, outbound_click,
 * analysis_failed) dicatat langsung oleh server, bukan lewat endpoint ini.
 */
export const ClientEventSchema = z.discriminatedUnion('name', [
  z.object({
    name: z.literal('result_viewed'),
    analysisId: AnalysisIdSchema,
  }),
  z.object({
    name: z.literal('section_rated'),
    analysisId: AnalysisIdSchema,
    section: z.enum(SECTIONS),
    rating: z.enum(['up', 'down']),
  }),
  z.object({
    name: z.literal('followup_submitted'),
    analysisId: AnalysisIdSchema,
    applied: z.boolean(),
    interviewed: z.boolean().nullable(),
  }).refine((v) => v.applied || v.interviewed === null, {
    message: 'interviewed harus null jika belum melamar.',
    path: ['interviewed'],
  }),
]);

export type ClientEvent = z.infer<typeof ClientEventSchema>;

/** Pisahkan kolom utama (name, analysisId) dari payload agar mudah dianalisis. */
export function splitEvent(event: ClientEvent): {
  name: string;
  analysisId: string;
  payload: Record<string, unknown>;
} {
  const { name, analysisId, ...payload } = event;
  return { name, analysisId, payload };
}
