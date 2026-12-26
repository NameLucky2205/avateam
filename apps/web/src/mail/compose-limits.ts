import { t } from '@/i18n';
// Пределы вложений окна письма — чистые функции без обращения к API, чтобы их
// можно было проверять тестами без браузерного окружения.

/** Пределы — те же, что на сервере (apps/api/src/email/attachment-limits.ts). */
export const COMPOSE_FILE_MAX_BYTES = 20 * 1024 * 1024;
export const COMPOSE_TOTAL_MAX_BYTES = 25 * 1024 * 1024;

/** Причина, по которой файл приложить нельзя, — или null. Чистая функция. */
export function attachmentProblem(currentBytes: number, file: { size: number }): string | null {
  if (file.size <= 0) return t('Пустой файл');
  if (file.size > COMPOSE_FILE_MAX_BYTES) return t('Файл больше 20 МБ — почтовые серверы такое не примут');
  if (currentBytes + file.size > COMPOSE_TOTAL_MAX_BYTES) {
    return t('Вложения письма вместе больше 25 МБ — уберите что-нибудь или отправьте ссылкой');
  }
  return null;
}
