import { sniffImageMime } from './image-type.js';

const MIME_SYNTAX_RE = /^[\w.+-]+\/[\w.+-]+$/;

const DANGEROUS_UPLOAD_MIMES: ReadonlySet<string> = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'text/javascript',
  'application/javascript',
  'application/x-javascript',
]);

const SAFE_DOWNLOAD_MIMES: ReadonlySet<string> = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'text/plain',
  'application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

/**
 * Проверка заявленного MIME вложения при загрузке:
 * опасные типы (HTML/SVG/JS) и поддельные image/* (по magic bytes)
 * сохраняем как application/octet-stream.
 */
export function sanitizeUploadedAttachmentMime(
  rawMime: string | null | undefined,
  body: Buffer,
): string | null {
  if (typeof rawMime !== 'string') return null;
  const base = rawMime.split(';')[0]!.trim().toLowerCase().slice(0, 200);
  if (!base || !MIME_SYNTAX_RE.test(base)) return 'application/octet-stream';
  if (DANGEROUS_UPLOAD_MIMES.has(base)) return 'application/octet-stream';
  if (base.startsWith('image/')) {
    return sniffImageMime(body) ?? 'application/octet-stream';
  }
  return base;
}

/** Безопасный allowlist MIME при скачивании вложений: HTML/SVG/JS всегда уходят как octet-stream. */
export function safeDownloadMime(mimeType: string | null | undefined): string {
  if (typeof mimeType !== 'string') return 'application/octet-stream';
  const base = mimeType.split(';')[0]!.trim().toLowerCase();
  return SAFE_DOWNLOAD_MIMES.has(base) ? base : 'application/octet-stream';
}
