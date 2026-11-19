import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import { AppError, ERROR_CODES } from '../http/errors.js';

export interface CvLimits {
  maxPages: number;
  maxChars: number;
}

export interface UploadedFile {
  originalname: string;
  buffer: Buffer;
}

export interface ExtractedCv {
  text: string;
  format: 'pdf' | 'docx';
  /** Jumlah halaman. Hanya tersedia untuk PDF; DOCX tidak punya halaman tetap. */
  pages: number | null;
  truncated: boolean;
}

/** Di bawah ini dianggap tidak terbaca (mis. PDF hasil scan tanpa OCR). */
const MIN_READABLE_CHARS = 200;

const PDF_MAGIC = Buffer.from('%PDF-');
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/**
 * Ekstrak teks dari PDF/DOCX. Format ditentukan dari magic bytes, bukan dari
 * nama file atau mimetype yang dikirim klien.
 */
export async function extractCvText(file: UploadedFile, limits: CvLimits): Promise<ExtractedCv> {
  const format = detectFormat(file);

  const raw =
    format === 'pdf'
      ? await extractPdf(file.buffer, limits.maxPages)
      : await extractDocx(file.buffer);

  const normalized = normalizeText(raw.text);
  if (normalized.length < MIN_READABLE_CHARS) {
    throw new AppError(
      422,
      ERROR_CODES.CV_UNREADABLE,
      'Teks CV tidak terbaca. Pastikan file bukan hasil scan gambar dan berisi teks yang bisa dipilih.',
    );
  }

  const truncated = normalized.length > limits.maxChars;
  return {
    text: truncated ? normalized.slice(0, limits.maxChars) : normalized,
    format,
    pages: raw.pages,
    truncated,
  };
}

function detectFormat(file: UploadedFile): 'pdf' | 'docx' {
  const name = file.originalname.toLowerCase();

  if (name.endsWith('.pdf') && file.buffer.subarray(0, 5).equals(PDF_MAGIC)) return 'pdf';
  if (name.endsWith('.docx') && file.buffer.subarray(0, 4).equals(ZIP_MAGIC)) return 'docx';

  throw new AppError(
    415,
    ERROR_CODES.FILE_TYPE_UNSUPPORTED,
    'Format file tidak didukung. Unggah CV dalam format PDF atau DOCX (bukan DOC lama).',
  );
}

async function extractPdf(buffer: Buffer, maxPages: number): Promise<{ text: string; pages: number }> {
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const result = await parser.getText();
    const pages = result.total;
    if (pages > maxPages) {
      throw new AppError(
        422,
        ERROR_CODES.PDF_TOO_MANY_PAGES,
        `CV terlalu panjang (${pages} halaman). Maksimal ${maxPages} halaman.`,
      );
    }
    return { text: result.text, pages };
  } catch (err) {
    if (err instanceof AppError) throw err;
    // Pesan parser tidak diteruskan ke klien: bisa memuat detail internal.
    throw new AppError(422, ERROR_CODES.CV_UNREADABLE, 'File PDF tidak dapat dibaca.');
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

async function extractDocx(buffer: Buffer): Promise<{ text: string; pages: null }> {
  try {
    const result = await mammoth.extractRawText({ buffer });
    return { text: result.value, pages: null };
  } catch {
    throw new AppError(422, ERROR_CODES.CV_UNREADABLE, 'File DOCX tidak dapat dibaca.');
  }
}

/** Rapikan spasi dan baris kosong berlebih agar token LLM tidak terbuang. */
export function normalizeText(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/[\t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
