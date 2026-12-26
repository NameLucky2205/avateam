import type { RecordAttachment } from '../api';
import { attachmentOrigin } from './attachment-rules';
import { t, intlLocale } from '@/i18n';

export type PreviewKind = 'image' | 'pdf' | 'text' | 'docx' | 'xlsx' | null;
export type AttachmentGrouping = 'none' | 'type' | 'source' | 'date';
export interface AttachmentGroup { key: string; label: string; items: RecordAttachment[] }

/** SVG/HTML не открываем документом: вложение не должно выполнять свой код. */
export function previewKind(attachment: Pick<RecordAttachment, 'filename' | 'mimeType'>): PreviewKind {
  const mime = (attachment.mimeType ?? '').toLowerCase().split(';')[0]?.trim() ?? '';
  if (/^image\/(png|jpeg|gif|webp|bmp|avif)$/.test(mime)) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  const generic = !mime || mime === 'application/octet-stream';
  if (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      || (generic && /\.docx$/i.test(attachment.filename))) return 'docx';
  if (mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      || (generic && /\.xlsx$/i.test(attachment.filename))) return 'xlsx';
  if (['text/plain', 'text/csv', 'application/json'].includes(mime)) return 'text';
  return null;
}

export function attachmentType(attachment: Pick<RecordAttachment, 'filename' | 'mimeType'>): string {
  const mime = (attachment.mimeType ?? '').toLowerCase();
  if (mime.startsWith('image/')) return t('Изображения');
  if (mime.startsWith('audio/')) return t('Аудио');
  if (mime.startsWith('video/')) return t('Видео');
  if (/\.(zip|rar|7z|gz|tar)$/i.test(attachment.filename)) return t('Архивы');
  if (/\.(xlsx?|ods|csv)$/i.test(attachment.filename)) return t('Таблицы');
  if (/\.(pdf|docx?|odt|txt|rtf)$/i.test(attachment.filename)) return t('Документы');
  return t('Другие файлы');
}

// Дата загрузки в списке отображается в локальном поясе браузера.
function uploadDay(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return [String(d.getFullYear()).padStart(4, '0'), String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0')].join('-');
}

export function browseAttachments(
  attachments: readonly RecordAttachment[], query: string, grouping: AttachmentGrouping,
): AttachmentGroup[] {
  const words = query.toLocaleLowerCase(intlLocale()).trim().split(/\s+/).filter(Boolean);
  const groups = new Map<string, RecordAttachment[]>();
  for (const attachment of attachments) {
    const haystack = [attachment.filename, attachmentOrigin(attachment), attachment.extracted?.subject,
      attachment.extracted?.kind, attachment.extracted?.number].filter(Boolean).join(' ').toLocaleLowerCase(intlLocale());
    if (!words.every((word) => haystack.includes(word))) continue;
    const key = grouping === 'date' ? uploadDay(attachment.createdAt)
      : grouping === 'type' ? attachmentType(attachment)
      : grouping === 'source' ? attachmentOrigin(attachment) || t('Источник не указан') : '';
    const group = groups.get(key) ?? [];
    group.push(attachment);
    groups.set(key, group);
  }
  if (grouping === 'date') {
    return [...groups].sort(([a], [b]) => b.localeCompare(a)).map(([key, items]) => ({
      key, items, label: key ? key.split('-').reverse().join('.') : t('Дата не указана'),
    }));
  }
  return [...groups].map(([key, items]) => ({ key, label: key, items }));
}
