import { i18n, t } from '@/i18n';
// Файлы клиента в сообщении ленты (мессенджеры, channels/bots/files.ts на сервере).
// Сервер пишет в payload.files вид, имя и размер, а когда файл скачан — и
// attachmentId вложения обращения, а когда все попытки скачать исчерпаны —
// failed: true. Ссылки-источники в ленту не попадают.

const KIND_LABEL: Record<string, string> = {
  photo: i18n('Фото'), file: i18n('Файл'), video: i18n('Видео'), audio: i18n('Аудио'), voice: i18n('Голосовое сообщение'),
};

export interface ActionFile {
  key: number; label: string; attachmentId: number | null; size: number | null;
  /** Сервер бросил попытки скачать файл с платформы — ждать больше нечего. */
  failed: boolean;
}

export function actionFiles(payload: Record<string, unknown> | null | undefined): ActionFile[] {
  const raw = payload?.files;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((f, key): ActionFile[] => {
    if (!f || typeof f !== 'object') return [];
    const file = f as Record<string, unknown>;
    const name = typeof file.name === 'string' && file.name.trim() ? file.name.trim() : null;
    const kindLabel = KIND_LABEL[String(file.kind)];
    const label = name ?? (kindLabel ? t(kindLabel) : t('Файл'));
    const attachmentId = typeof file.attachmentId === 'number' ? file.attachmentId : null;
    const size = typeof file.size === 'number' ? file.size : null;
    const failed = attachmentId == null && file.failed === true;
    return [{ key, label, attachmentId, size, failed }];
  });
}
