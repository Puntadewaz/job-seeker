/**
 * Verifikasi captcha sebelum memanggil AI. Token dari widget WAJIB diverifikasi di server.
 * Gagal dalam bentuk apa pun (token kosong, jaringan, respons tidak valid) = ditolak (fail-closed).
 */
export interface CaptchaVerifier {
  verify(token: string | undefined): Promise<boolean>;
}

/** Hanya untuk mode lokal tanpa Turnstile. Di Vercel captcha wajib (lihat config.ts). */
export const noopCaptcha: CaptchaVerifier = {
  async verify() {
    return true;
  },
};

export const TURNSTILE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const MAX_TOKEN_LENGTH = 2048;

/**
 * Cloudflare Turnstile (siteverify). Kami TIDAK mengirim IP pengguna ke Cloudflare
 * (minimasi data); token dan secret saja.
 */
export function createTurnstileVerifier(
  secretKey: string,
  opts: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): CaptchaVerifier {
  return {
    async verify(token) {
      if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return false;
      try {
        const res = await (opts.fetchImpl ?? fetch)(TURNSTILE_SITEVERIFY_URL, {
          method: 'POST',
          body: new URLSearchParams({ secret: secretKey, response: token }),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 5_000),
        });
        if (!res.ok) return false;
        const data = (await res.json()) as { success?: unknown };
        return data.success === true;
      } catch {
        return false;
      }
    },
  };
}
