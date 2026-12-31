// Записи, которых ассистент касался, отвечая на вопрос.
//
// Без них ответ приходится доискивать руками: «нашёл задачу 60225» — и человек
// идёт набирать номер в поиске. Ссылка превращает ответ в работу: увидел —
// открыл карточку.
//
// Вытаскиваем их из результатов ЧИТАЮЩИХ инструментов, а не просим модель
// перечислить: модель ошибается в числах, а результат инструмента — это то, что
// человек и так уже вправе видеть (инструменты работают под его Viewer).

/** Ссылка на запись или статью базы знаний рядом с ответом ассистента. */
export interface RecordReference {
  id: number;
  title: string;
  objectTypeKey: string;
  statusName: string | null;
  /** Тип источника: запись (по умолчанию) или статья базы знаний (GitLab #308). */
  kind?: 'record' | 'wiki';
  /** Пространство статьи базы знаний (если kind === 'wiki'). */
  space?: 'wiki' | 'helpdesk';
}

/** Инструменты, чьи результаты содержат записи. */
const RECORD_TOOLS: readonly string[] = ['search_records', 'my_tasks', 'get_record', 'list_records', 'board_cards'];

/** Инструменты, чьи результаты содержат статьи базы знаний. */
const WIKI_TOOLS: readonly string[] = ['wiki_search', 'wiki_get'];

/** Больше десятка ссылок — это уже список, а не подсказка к ответу. */
const MAX_REFERENCES = 10;

/** Вытащить записи и статьи базы знаний из результата одного вызова инструмента. */
export function collectReferences(tool: string, result: unknown): RecordReference[] {
  if (!result) return [];

  if (WIKI_TOOLS.includes(tool)) {
    const items = tool === 'wiki_search'
      ? (Array.isArray((result as { pages?: unknown }).pages) ? (result as { pages: unknown[] }).pages : [])
      : [result];
    return items
      .map((item) => toWikiReference(item))
      .filter((r): r is RecordReference => r !== null);
  }

  if (!RECORD_TOOLS.includes(tool)) return [];

  const items = Array.isArray(result)
    ? result
    : Array.isArray((result as { data?: unknown }).data)
      ? (result as { data: unknown[] }).data
      : Array.isArray((result as { cards?: unknown }).cards)
        ? (result as { cards: unknown[] }).cards
        : [result];

  return items
    .map((item) => toReference(item))
    .filter((r): r is RecordReference => r !== null);
}

/** Слить ссылки за ответ: без повторов и не больше разумного числа. */
export function mergeReferences(refs: readonly RecordReference[]): RecordReference[] {
  const seen = new Set<string>();
  const out: RecordReference[] = [];
  for (const ref of refs) {
    const key = `${ref.kind ?? 'record'}:${ref.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
    if (out.length >= MAX_REFERENCES) break;
  }
  return out;
}

/** Похоже ли это на запись: нужен id и заголовок, иначе по ссылке нечего узнать. */
function toReference(item: unknown): RecordReference | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const obj = item as Record<string, unknown>;
  const id = Number(obj.id);
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  if (!Number.isFinite(id) || id <= 0 || title.length === 0) return null;
  return {
    id,
    title,
    objectTypeKey: typeof obj.objectTypeKey === 'string'
      ? obj.objectTypeKey
      : (typeof obj.typeKey === 'string' ? obj.typeKey : ''),
    statusName: typeof obj.statusName === 'string' ? obj.statusName : null,
  };
}

/** Источник из базы знаний (wiki_search / wiki_get). */
function toWikiReference(item: unknown): RecordReference | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const obj = item as Record<string, unknown>;
  const id = Number(obj.id);
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  if (!Number.isFinite(id) || id <= 0 || title.length === 0) return null;
  const space: 'wiki' | 'helpdesk' = obj.space === 'helpdesk' ? 'helpdesk' : 'wiki';
  return {
    id,
    title,
    objectTypeKey: 'wiki',
    statusName: space === 'helpdesk' ? 'Поддержка' : 'Компания',
    kind: 'wiki',
    space,
  };
}
