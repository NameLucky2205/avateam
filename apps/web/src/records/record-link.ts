// Прямые ссылки на записи через чистый путь (как permalink Planfix /task/<id>).
// Путь единый для всех типов объектов: <base>record/<id>. Роутера в приложении
// нет — синхронизацию адресной строки делаем через History API (pushState/popstate).
//
// Прод: для перезагрузки по такому пути на статике нужен SPA-fallback
// (любой неизвестный путь → index.html). В dev это уже обеспечивает Vite.

function base(): string {
  const b = import.meta.env.BASE_URL || '/';
  return b.endsWith('/') ? b : `${b}/`;
}

/** Чистый путь к записи: <base>record/<id> (единый для всех типов объектов). */
export function recordPath(id: number): string {
  return `${base()}record/${id}`;
}

/** Полная shareable-ссылка на запись. */
export function recordUrl(id: number): string {
  return `${window.location.origin}${recordPath(id)}`;
}

/** Корневой путь приложения (учитывает base). */
export function homePath(): string {
  return base();
}

/**
 * Полная ссылка на экран с хэшем: <origin><base>#<hash>.
 *
 * Ссылки на записи учитывают BASE_URL, а ссылка «поделиться статьёй» собиралась
 * как origin + '/#…' напрямую. При развёртывании в подкаталоге такая ссылка вела
 * мимо приложения — в корень чужого сайта.
 */
export function hashUrl(hash: string): string {
  const clean = hash.startsWith('#') ? hash.slice(1) : hash;
  return `${window.location.origin}${base()}#${clean}`;
}

/** Если текущий путь — /record/<id>, вернуть id, иначе null. */
export function parseRecordId(pathname: string = window.location.pathname): number | null {
  const b = base().replace(/\/$/, '');
  const m = new RegExp(`^${b}/record/(\\d+)/?$`).exec(pathname);
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isFinite(id) ? id : null;
}

/*
 * Хэш при смене пути сохраняем.
 *
 * В хэше лежит раздел (#view=dev) и вкладка карточки. pushState писал только
 * путь, и хэш пропадал: карточка, открытая в «Разработке», после обновления
 * страницы или по скопированной ссылке открывалась в «Задачах» — другим видом
 * и без доски слева. Раздел — часть адреса, а не состояние в памяти вкладки.
 */
function withHash(path: string): string {
  const hash = window.location.hash;
  return hash && hash !== '#' ? `${path}${hash}` : path;
}

/** Затолкать чистый путь записи в адресную строку (без перезагрузки). */
export function pushRecordPath(id: number): void {
  if (window.location.pathname !== recordPath(id)) {
    window.history.pushState({ record: id }, '', withHash(recordPath(id)));
    window.dispatchEvent(new Event('avateam:navigation'));
  }
}

/** Вернуть адресную строку на корневой путь приложения. */
export function pushHomePath(): void {
  if (window.location.pathname !== homePath()) {
    window.history.pushState({}, '', withHash(homePath()));
    window.dispatchEvent(new Event('avateam:navigation'));
  }
}
