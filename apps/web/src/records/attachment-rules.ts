// Правила вкладки «Файлы»: чьё вложение можно править и что считать повтором.
// Чистые функции — их проверяют тесты (attachment-rules.test.ts); сервер
// проверяет то же самое в files/record-attachments.ts.

import type { RecordAttachment } from '../api';
import { t } from '@/i18n';

export interface AttachmentViewer {
  id: number;
  role: string;
}

/**
 * Переименовать и удалить можно только загруженное из карточки — своё или,
 * владельцу и администратору, любое. Вложения писем и Planfix — переписка,
 * из карточки они не правятся.
 */
export function canManageAttachment(
  att: Pick<RecordAttachment, 'source' | 'uploadedBy'>, viewer: AttachmentViewer | null,
): boolean {
  if (!viewer || att.source !== 'upload') return false;
  if (viewer.role === 'owner' || viewer.role === 'admin') return true;
  return att.uploadedBy != null && att.uploadedBy === viewer.id;
}

const normalizeName = (name: string): string => name.trim().toLowerCase();

/**
 * Уже приложенный файл с тем же именем. Повторная загрузка молча давала два
 * неотличимых элемента списка (жучок №177) — теперь о ней спрашивают.
 */
export function findSameName<T extends Pick<RecordAttachment, 'filename'>>(
  existing: readonly T[], filename: string,
): T | null {
  const wanted = normalizeName(filename);
  return existing.find((a) => normalizeName(a.filename) === wanted) ?? null;
}

/** Подпись «кто приложил» под файлом; у писем и Planfix — источник. */
export function attachmentOrigin(att: Pick<RecordAttachment, 'source' | 'uploadedByName'>): string {
  if (att.uploadedByName?.trim()) return t('приложил {v0}', { v0: att.uploadedByName.trim() });
  if (att.source === 'email') return t('из письма');
  if (att.source === 'planfix') return t('из Planfix');
  if (att.source === 'upload') return t('загружен из карточки');
  return '';
}
