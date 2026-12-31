// Адрес открытого экрана в hash: раздел и выбранная в списке запись.
//
// Зачем: раздел и раньше сохранялся (#view=type:contract), но открытая в списке
// карточка — нет, и после F5 она закрывалась. Пишем оба значения в один hash,
// не затирая друг друга: раздел меняет App, запись — список записей.

/** Разобрать hash в набор пар. Битый hash или %-кодировка не должны ничего ломать. */
function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function rawPartsFromHash(hash: string): Map<string, string> {
  const map = new Map<string, string>();
  const raw = hash.replace(/^#/, '');
  for (const chunk of raw.split('&')) {
    const eq = chunk.indexOf('=');
    if (eq <= 0) continue;
    map.set(safeDecode(chunk.slice(0, eq)), chunk.slice(eq + 1));
  }
  return map;
}

function partsFromHash(hash: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const [k, v] of rawPartsFromHash(hash)) {
    map.set(k, safeDecode(v));
  }
  return map;
}

function parts(): Map<string, string> {
  return partsFromHash(window.location.hash);
}

export function parsePositiveRecordId(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^[1-9]\d{0,15}$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function write(map: Map<string, string>, push = false): void {
  // Сохраняем читаемый вид двоеточия в `#view=type:contract`, кодируя разделители (&, =, #, %).
  const enc = (s: string): string => encodeURIComponent(s).replace(/%3A/gi, ':');
  const hash = [...map.entries()].map(([k, v]) => `${enc(k)}=${enc(v)}`).join('&');
  const url = `${window.location.pathname}${hash ? `#${hash}` : ''}`;
  if (push && window.location.href !== new URL(url, window.location.href).href) {
    history.pushState(history.state, '', url);
  } else {
    history.replaceState(history.state, '', url);
  }
  window.dispatchEvent(new Event('avateam:navigation'));
}

/** Значение по ключу (`view` или `rec`). */
export function readHash(key: string): string | null {
  return parts().get(key) ?? null;
}

/** Исходное (недекодированное) значение по ключу — когда вызывающему коду важно отличить битую %-кодировку. */
export function readRawHash(key: string): string | null {
  return rawPartsFromHash(window.location.hash).get(key) ?? null;
}

/** Значение query-параметра из строки поиска (`?rec=60903`). */
export function readQueryParam(key: string, search: string = window.location.search): string | null {
  if (!search) return null;
  return new URLSearchParams(search).get(key);
}

/** Записать значение, сохранив остальные. null — убрать ключ. */
export function writeHash(key: string, value: string | null, options?: { push?: boolean }): void {
  const map = parts();
  if (value == null || value === '') map.delete(key);
  else map.set(key, value);
  write(map, options?.push);
}

/**
 * Записать несколько ключей одним шагом истории. По одному нельзя: «Назад»
 * останавливался бы на полпути, например на новом экране со старым проектом.
 */
export function writeHashKeys(
  values: Readonly<Record<string, string | null>>, options?: { push?: boolean },
): void {
  const map = parts();
  for (const [key, value] of Object.entries(values)) {
    if (value == null || value === '') map.delete(key);
    else map.set(key, value);
  }
  write(map, options?.push);
}

/**
 * Прямая ссылка на запись через query (`?rec=60903`) или hash (`#rec=60903`,
 * `#view=...&rec=60903`). Сначала смотрим hash, затем query.
 */
export function readDeepLinkRecordId(
  loc: Pick<Location, 'hash' | 'search'> = window.location,
): number | null {
  const fromHash = parsePositiveRecordId(partsFromHash(loc.hash).get('rec') ?? null);
  if (fromHash != null) return fromHash;
  return parsePositiveRecordId(readQueryParam('rec', loc.search));
}

/**
 * Самостоятельный deep-link на запись (`/?rec=60903` или `/#rec=60903` без `view=`).
 * В отличие от `#view=type:deal&rec=7` (открытой рядом со списком), такую ссылку
 * открывает оболочка App поверх любого раздела — даже когда стартовый экран «Сегодня».
 */
export function isStandaloneRecordLink(
  loc: Pick<Location, 'hash' | 'search'> = window.location,
): boolean {
  const hashMap = partsFromHash(loc.hash);
  const queryId = parsePositiveRecordId(readQueryParam('rec', loc.search));
  if (queryId != null) return true;
  const hashId = parsePositiveRecordId(hashMap.get('rec') ?? null);
  return hashId != null && !hashMap.has('view');
}

/** Номер записи, открытой в списке до обновления страницы (или из `?rec=`/`#rec=`). */
export function readOpenRecordId(): number | null {
  return readDeepLinkRecordId();
}

/**
 * Ключи адреса, которые принадлежат одному разделу: открытая доска и статья
 * «Разработки», день и вид календаря, ветка письма, подраздел настроек, дело
 * документооборота.
 *
 * Хэш общий, и при смене раздела меняли только `view` — остальное ехало дальше:
 * в адресе сделок оставался «&board=5» из «Разработки» (жучок №152), а ссылка
 * на «Обзор» несла «s=notifications» от настроек.
 */
export const SECTION_HASH_KEYS: Readonly<Record<string, readonly string[]>> = {
  // screen — вкладка «Разработки» («Отчёты», «Проекты»…), GitLab #145.
  // project — проект, внутри которого открыт экран (GitLab #387).
  // settings — раздел «Настроек проекта» (GitLab #397).
  // release, releases, vproduct, version — релизы и страница версии продукта (GitLab #392, #393);
  // run — открытый прогон агента внутри «Разбора» (GitLab #382);
  // qaRelease — фильтр по релизу на экране «Проверка» (GitLab #429);
  // devView — сохранённый вид отбора задач «Разработки» (GitLab #415).
  dev: ['board', 'wiki', 'screen', 'project', 'settings', 'release', 'releases', 'vproduct', 'version', 'run', 'qaRelease', 'devView'],
  knowledge: ['article', 'space'],
  calendar: ['cal', 'caldate'],
  mail: ['thread'],
  // tpl — часть раздела «Шаблоны документов»: договоры Word или печатные формы.
  settings: ['s', 'tpl'],
  documents: ['case', 'contracts'],
  finance: ['ftab'],
  help: ['topic'],
};

/** Уход из раздела: убрать из адреса его ключи. Остальное не трогаем. */
export function dropSectionHash(section: string): void {
  const keys = SECTION_HASH_KEYS[section];
  if (!keys) return;
  const map = parts();
  let changed = false;
  for (const key of keys) changed = map.delete(key) || changed;
  if (changed) write(map);
}

function removeSectionKeys(map: Map<string, string>, keep: string | null): boolean {
  let changed = false;
  for (const [section, keys] of Object.entries(SECTION_HASH_KEYS)) {
    if (section === keep) continue;
    for (const key of keys) changed = map.delete(key) || changed;
  }
  return changed;
}

/** Убрать ключи всех разделов, кроме того, куда идём. */
export function dropOtherSectionsHash(keep: string): void {
  const map = parts();
  if (removeSectionKeys(map, keep)) write(map);
}

/**
 * Переход между верхнеуровневыми разделами за один шаг истории: убирает ключи
 * покинутого раздела и `tab`, записывает `view`. При `push: true` добавляет
 * запись в историю, оставляя прежний адрес (вместе с доской, фильтром и т.д.)
 * нетронутым для кнопок «Назад» и «Вперёд» браузера.
 */
export function transitionViewHash(
  targetView: string,
  options?: { dropSection?: string | null; dropTab?: boolean; push?: boolean },
): void {
  const map = parts();
  const prevView = map.get('view') ?? null;
  if (options?.dropSection) {
    const keys = SECTION_HASH_KEYS[options.dropSection];
    if (keys) {
      for (const key of keys) map.delete(key);
    }
  }
  if (options?.dropTab) map.delete('tab');
  map.set('view', targetView);
  const shouldPush = Boolean(options?.push && prevView && prevView !== targetView);
  write(map, shouldPush);
}

/**
 * Переход по шапке между разделами. «Назад» возвращает ровно туда, откуда ушли
 * (включая реестр документооборота и ключи прежнего раздела). Записываем новый
 * адрес одним шагом истории, чтобы очистка ключей не затирала предыдущий экран.
 */
export function prepareHeaderNavigation(target: string, options?: { replace?: boolean }): void {
  const map = parts();
  const from = map.get('view');
  const keep = target === 'documents' ? null : target;
  if (from && from !== target) {
    removeSectionKeys(map, keep);
    map.delete('tab');
    map.set('view', target);
    write(map, !options?.replace);
  } else {
    let changed = removeSectionKeys(map, keep);
    changed = map.delete('tab') || changed;
    if (from !== target) {
      map.set('view', target);
      changed = true;
    }
    if (changed) write(map);
  }
}
