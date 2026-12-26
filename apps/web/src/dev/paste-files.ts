import { t } from '@/i18n';
/**
 * Файлы из буфера обмена → то, что можно приложить к задаче.
 *
 * Снимок экрана приходит из буфера почти голым: у него бывает пустое имя, а
 * размер узнаётся только здесь. Разбор вынесен из формы, потому что ошибка в
 * нём тихая: файл без имени уедет на сервер как «file», а слишком большой —
 * упрётся в потолок уже после создания задачи, когда сказать об этом поздно.
 *
 * Чистые функции без Vue: проверяются тестами (paste-files.test.ts).
 */

/** Потолок вложения на сервере — ATTACHMENT_MAX_BYTES в apps/api/src/server.ts. */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

export interface PickedFile {
  /** Файл уже с именем: загрузка берёт его из file.name, а не из подписи рядом. */
  file: File;
  /** То же имя для показа в форме. */
  name: string;
}

export interface PickResult {
  accepted: PickedFile[];
  /** Имена файлов, не прошедших по размеру, — о них говорим человеку. */
  tooBig: string[];
}

/** Имя вложения: своё у файла, сгенерированное — у снимка из буфера. */
export function attachmentName(file: File, now: Date = new Date()): string {
  if (file.name) return file.name;
  const ext = (file.type.split('/')[1] ?? 'png').replace(/[^a-z0-9]/gi, '') || 'png';
  const time = now.toTimeString().slice(0, 8).replace(/:/g, '-');
  return t('снимок-{v0}.{v1}', { v0: time, v1: ext });
}

/** Разобрать вставленные файлы: что берём, что не проходит по размеру. */
export function pickPastedFiles(
  files: readonly File[], maxBytes: number = MAX_FILE_BYTES, now: Date = new Date()
): PickResult {
  const accepted: PickedFile[] = [];
  const tooBig: string[] = [];
  for (const file of files) {
    const name = attachmentName(file, now);
    if (file.size > maxBytes) { tooBig.push(name); continue; }
    /*
     * Безымянному снимку имя пришиваем к самому файлу, а не держим рядом:
     * загрузка вложения берёт file.name, и подпись в форме до сервера не
     * доезжала — на сервере оказывался «file» (проверено вживую).
     */
    accepted.push({ file: file.name ? file : new File([file], name, { type: file.type }), name });
  }
  return { accepted, tooBig };
}

/** Показывать ли миниатюру: у картинки — да, у остального — скрепку. */
export function isImage(file: File): boolean {
  return file.type.startsWith('image/');
}

/**
 * Что остаётся в форме после отправки файлов.
 *
 * Было (аудит QA 16.10.2026, L7): после создания задачи список заменяли
 * недоехавшими — а файл, вставленный, пока задача сохранялась, в отправку не
 * попал и пропадал молча. Стало: недоехавшие из отправленных плюс всё, что
 * добавили за время сохранения. Сравнение по ссылке: это те же объекты списка.
 */
export function remainingAfterUpload<T>(
  current: readonly T[], sent: readonly T[], failed: readonly T[]
): T[] {
  // Недоехавший, но убранный человеком за время сохранения, назад не воскрешаем.
  return [...failed.filter((p) => current.includes(p)), ...current.filter((p) => !sent.includes(p))];
}
