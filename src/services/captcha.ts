/**
 * Slot captcha untuk publish. MVP: mode 'off' (selalu lolos).
 * Saat publish, implementasikan verifier (mis. Cloudflare Turnstile) dengan
 * antarmuka yang sama; route analisis tidak perlu berubah.
 */
export interface CaptchaVerifier {
  verify(token: string | undefined, ip: string): Promise<boolean>;
}

export const noopCaptcha: CaptchaVerifier = {
  async verify() {
    return true;
  },
};
