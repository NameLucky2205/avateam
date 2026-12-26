// Ссылки на наши файлы внутри документа: распознавание и имя файла.
//
// Вход в систему — по токену в localStorage, и обычный переход по ссылке его не
// несёт: <a href> не умеет слать заголовок Authorization, ровно как <img src>
// (см. page-images.ts). Поэтому клик по вложению в странице получал 401 —
// браузер открывал пустую вкладку, а человек видел, что «файл не открывается».
//
// Лечится тем же приёмом, что и картинки: клик перехватывается, содержимое
// запрашивается с токеном и отдаётся браузеру как готовый blob. Здесь — только
// чистые правила (что считать своей ссылкой и как узнать имя файла), сам запрос
// в api.ts, обработчик клика в RecordPageEditor.vue.

/** Свои адреса: вложение статьи вики и вложение записи. */
const INTERNAL_FILE_RE = /^\/api\/(wiki-files\/[a-f0-9]{64}|attachments\/\d+\/download)$/;

/** Это ссылка на наш файл, которую браузер сам скачать не сможет? */
export function isInternalFileHref(href: string | null | undefined): boolean {
  return typeof href === 'string' && INTERNAL_FILE_RE.test(href);
}

/**
 * Имя файла из заголовка ответа. Сервер шлёт его в RFC 5987
 * (`filename*=UTF-8''…`) — кириллица иначе не переживает заголовок.
 * Пустая строка — заголовка нет или он не разобран, имя возьмём из текста ссылки.
 */
export function fileNameFromDisposition(header: string | null | undefined): string {
  if (typeof header !== 'string') return '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[1]!.trim());
    } catch {
      return '';
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain ? plain[1]!.trim() : '';
}

/** Имя из подписи ссылки: скрепка и размер в скобках — оформление, не имя. */
export function fileNameFromLabel(label: string | null | undefined): string {
  return (label ?? '')
    .replace(/^[\s\u{1F4CE}]+/u, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim();
}
