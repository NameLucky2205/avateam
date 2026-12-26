// Ключ задач проекта (GitLab #372, миграция 0325).
//
// У всех задач исторически одна приставка: AVA-<номер записи>. Свой ключ
// проекта меняет только буквы — KZ-60408 вместо AVA-60408. Номер остаётся
// номером записи, поэтому задачи не перенумеровываются, а старое написание
// продолжает находить ту же задачу. Здесь — правила ключа, подбор из названия
// и список ключей аккаунта для разбора коммитов и веток.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';

/** Латинская буква, затем буквы и цифры: всего 2–6 знаков. */
export const PROJECT_KEY_RE = /^[A-Z][A-Z0-9]{1,5}$/;

/** Заняты системой: общий ключ задач и ключ задач старой доски. */
export const RESERVED_PROJECT_KEYS: readonly string[] = ['AVA', 'TASK'];

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** Приводит ввод к виду ключа; null — пусто. Ошибку формата бросает вызывающий. */
export function normalizeProjectKey(value: unknown): string | null {
  if (value == null) return null;
  const key = String(value).trim().toUpperCase();
  return key === '' ? null : key;
}

/** Почему ключ нельзя выдать; null — можно. Занятость другим проектом проверяется по базе. */
export function projectKeyProblem(key: string): string | null {
  if (!PROJECT_KEY_RE.test(key)) return 'Ключ — от 2 до 6 латинских букв и цифр, первая — буква';
  if (RESERVED_PROJECT_KEYS.includes(key)) return `Ключ ${key} занят системой`;
  return null;
}

/** Слова названия латиницей: «КластерЗадач (App)» → ['Klaster', 'Zadach', 'App']. */
function latinWords(name: string): string[] {
  return String(name ?? '')
    // Горб внутри слова — граница: «КластерЗадач» это два слова.
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .map((word) => [...word].map((ch) => {
      const lower = ch.toLowerCase();
      const latin = lower in TRANSLIT ? TRANSLIT[lower]! : ch;
      return ch === lower ? latin : latin.charAt(0).toUpperCase() + latin.slice(1);
    }).join('').replace(/[^A-Za-z0-9]/g, ''))
    .filter(Boolean);
}

const VOWELS = new Set(['A', 'E', 'I', 'O', 'U', 'Y']);

/**
 * Ключ из названия. Несколько слов — первые буквы («Проектный офис» → PO),
 * одно слово — первая буква и следующие согласные («PLATFORM» → PLT).
 * Занятый или системный ключ получает цифру: KZ → KZ2.
 */
export function suggestProjectKey(name: string, taken: Iterable<string> = []): string | null {
  const words = latinWords(name).filter((w) => /^[A-Za-z]/.test(w));
  if (!words.length) return null;
  let base: string;
  if (words.length >= 2) {
    base = words.slice(0, 4).map((w) => w.charAt(0)).join('').toUpperCase();
  } else {
    const word = words[0]!.toUpperCase();
    const rest = [...word.slice(1)].filter((ch) => /[A-Z]/.test(ch));
    const consonants = rest.filter((ch) => !VOWELS.has(ch));
    base = (word.charAt(0) + consonants.join('')).slice(0, 3);
    if (base.length < 3) base = word.replace(/[^A-Z0-9]/g, '').slice(0, 3);
    if (base.length < 2) base = `${base}X`;
  }
  const busy = new Set([...taken].map((k) => k.toUpperCase()).concat(RESERVED_PROJECT_KEYS));
  if (!busy.has(base)) return base;
  for (let n = 2; n <= 99; n++) {
    const candidate = `${base.slice(0, 6 - String(n).length)}${n}`;
    if (!busy.has(candidate)) return candidate;
  }
  return null;
}

/** Ключ задачи для показа: с ключом проекта — «KZ-60408», без него — «AVA-60408». */
export function projectTaskKey(recordId: number, projectKey: string | null | undefined): string {
  return `${projectKey && PROJECT_KEY_RE.test(projectKey) ? projectKey : 'AVA'}-${recordId}`;
}

function missingTable(e: unknown): boolean {
  const code = (e as { code?: string } | null)?.code;
  return code === '42P01' || code === '42703';
}

/**
 * Все ключи проектов аккаунта, действующие и прежние: по ним разбор коммитов
 * и веток узнаёт «KZ-60408». База без миграции 0325 — ключей нет, разбор
 * работает как раньше, только с AVA.
 */
export async function projectTaskKeys(): Promise<string[]> {
  try {
    const acc = await accountId();
    const { rows } = await pool.query<{ key: string }>(
      `SELECT key FROM project_task_keys WHERE account_id = $1 ORDER BY key`, [acc]);
    return rows.map((r) => r.key).filter((k) => PROJECT_KEY_RE.test(k));
  } catch (e) {
    if (missingTable(e)) return [];
    throw e;
  }
}

/** Что предложить проекту без ключа: из его названия, мимо уже выданных. */
export async function suggestKeyForProject(projectId: number): Promise<string | null> {
  const acc = await accountId();
  const [project, keys] = await Promise.all([
    pool.query<{ title: string | null }>(
      `SELECT title FROM records WHERE id = $1 AND account_id = $2 AND deleted_at IS NULL`, [projectId, acc]),
    projectTaskKeys(),
  ]);
  const title = project.rows[0]?.title;
  return title ? suggestProjectKey(title, keys) : null;
}

/** Минимум, который нужен, чтобы спросить базу: пул или клиент транзакции. */
interface KeyQueryable { query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }> }

/**
 * Ключи проектов для пачки записей: запись → буквы ключа её проекта. Проект
 * берётся так же, как в карточке задачи: проект самой записи, иначе проект её
 * основной доски. Записей без ключа проекта в ответе нет — им остаётся общий
 * ключ. Показ ключа не должен ронять выгрузку или уведомление: без колонки
 * (старая схема) отдаём пусто.
 */
export async function projectKeysOfRecords(
  recordIds: readonly number[], account?: number, db: KeyQueryable = pool,
): Promise<Map<number, string>> {
  const ids = [...new Set(recordIds.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))];
  const out = new Map<number, string>();
  if (!ids.length) return out;
  const acc = account ?? await accountId();
  try {
    const result = await db.query(
      `SELECT r.id, pc.task_key
         FROM records r
         LEFT JOIN LATERAL (
           SELECT b.project_id
             FROM record_locations l
             JOIN boards b ON b.id = l.board_id AND b.account_id = $1
            WHERE l.record_id = r.id AND l.account_id = $1 AND b.project_id IS NOT NULL
            ORDER BY l.is_primary DESC, l.board_id ASC
            LIMIT 1
         ) loc ON true
         JOIN project_code pc
           ON pc.project_id = COALESCE(r.project_id, loc.project_id) AND pc.account_id = $1
        WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND pc.task_key IS NOT NULL`,
      [acc, ids]);
    for (const row of (result?.rows ?? []) as Array<{ id: number | string; task_key: string | null }>) {
      if (row.task_key) out.set(Number(row.id), row.task_key);
    }
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code !== '42P01' && code !== '42703') throw error;
  }
  return out;
}

/** Готовая функция «номер → ключ для показа» по загруженным ключам проектов. */
export function taskKeyFormatter(keys: ReadonlyMap<number, string>): (recordId: number) => string {
  return (recordId) => projectTaskKey(recordId, keys.get(Number(recordId)));
}
