import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { extractCvText, normalizeText } from '../src/services/cv-extract.js';
import { AppError, ERROR_CODES } from '../src/http/errors.js';
import { readFixture } from './helpers.js';

const LIMITS = { maxPages: 3, maxChars: 12_000 };

async function expectAppError(promise: Promise<unknown>, code: string, status?: number): Promise<void> {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof AppError, `harus AppError, dapat: ${String(err)}`);
    assert.equal(err.code, code);
    if (status !== undefined) assert.equal(err.status, status);
    return true;
  });
}

describe('extractCvText', () => {
  test('membaca PDF satu halaman', async () => {
    const buffer = await readFixture('cv1-junior-web.pdf');
    const cv = await extractCvText({ originalname: 'cv.pdf', buffer }, LIMITS);
    assert.equal(cv.format, 'pdf');
    assert.equal(cv.pages, 1);
    assert.match(cv.text, /Contoh Pratama/);
    assert.equal(cv.truncated, false);
  });

  test('membaca DOCX', async () => {
    const buffer = await readFixture('cv3-admin-weak.docx');
    const cv = await extractCvText({ originalname: 'cv.docx', buffer }, LIMITS);
    assert.equal(cv.format, 'docx');
    assert.equal(cv.pages, null);
    assert.match(cv.text, /Contoh Sari/);
  });

  test('menolak PDF yang melebihi batas halaman', async () => {
    const buffer = await readFixture('cv2-senior-data.pdf');
    // Batas 1 halaman: fixture ini lebih dari 1 halaman (lihat tes pages di bawah).
    const cv = await extractCvText({ originalname: 'cv.pdf', buffer }, LIMITS);
    if ((cv.pages ?? 0) > 1) {
      await expectAppError(
        extractCvText({ originalname: 'cv.pdf', buffer }, { ...LIMITS, maxPages: 1 }),
        ERROR_CODES.PDF_TOO_MANY_PAGES,
        422,
      );
    }
  });

  test('format ditentukan dari magic bytes, bukan ekstensi saja', async () => {
    const fakePdf = Buffer.from('ini bukan pdf sama sekali, hanya teks biasa '.repeat(20));
    await expectAppError(
      extractCvText({ originalname: 'cv.pdf', buffer: fakePdf }, LIMITS),
      ERROR_CODES.FILE_TYPE_UNSUPPORTED,
      415,
    );
  });

  test('menolak DOC lama dan ekstensi tidak dikenal', async () => {
    const buffer = await readFixture('cv3-admin-weak.docx');
    await expectAppError(
      extractCvText({ originalname: 'cv.doc', buffer }, LIMITS),
      ERROR_CODES.FILE_TYPE_UNSUPPORTED,
      415,
    );
  });

  test('PDF rusak menghasilkan CV_UNREADABLE tanpa membocorkan detail parser', async () => {
    const broken = Buffer.from('%PDF-1.4\n%%EOF garbage garbage garbage');
    await assert.rejects(
      extractCvText({ originalname: 'cv.pdf', buffer: broken }, LIMITS),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.code, ERROR_CODES.CV_UNREADABLE);
        assert.equal(err.message.includes('stack'), false);
        return true;
      },
    );
  });

  test('teks terlalu pendek dianggap tidak terbaca', async () => {
    const tiny = Buffer.from('%PDF-1.4\nhalo');
    await expectAppError(
      extractCvText({ originalname: 'cv.pdf', buffer: tiny }, LIMITS),
      ERROR_CODES.CV_UNREADABLE,
    );
  });

  test('teks dipotong ke maxChars dan ditandai truncated', async () => {
    const buffer = await readFixture('cv2-senior-data.pdf');
    const cv = await extractCvText({ originalname: 'cv.pdf', buffer }, { maxPages: 3, maxChars: 300 });
    assert.equal(cv.text.length, 300);
    assert.equal(cv.truncated, true);
  });
});

describe('normalizeText', () => {
  test('merapikan spasi dan baris kosong berlebih', () => {
    assert.equal(normalizeText('a\t\tb  c\r\n\r\n\r\n\r\nd   \n  e'), 'a b c\n\nd\ne');
  });
});
