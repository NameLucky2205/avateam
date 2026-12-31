/**
 * Справочник тегов: название и цвет, общие на все записи аккаунта.
 *
 * Сам тег на записи остаётся строкой в data.tags — так он и приехал из
 * Planfix, и так его набирают в карточке на ходу. Справочник добавляет три
 * вещи, которых не было: цвет, подсказку при вводе и переименование разом
 * везде. Переименование чинит главную беду свободных тегов: «Frontend»,
 * «frontend» и «фронт» жили как три разных.
 */
import { pool, tx } from './db.js';
import { accountId } from './metamodel.js';
import { recordReadScopeSql, type Viewer } from './records.js';
import { t } from '@avateam/shared';

export interface Tag {
  id: number;
  name: string;
  color: string | null;
  /** Сколько записей его носит — по нему видно, что живое, а что опечатка. */
  usage: number;
}

const MAX_NAME = 60;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { status: 400 });
}

/** Имя тега: непустое, без лишних пробелов, не длиннее MAX_NAME. */
function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') throw badRequest('Название тега — строка');
  const name = String(raw).replace(/\s+/g, ' ').trim();
  if (!name) throw badRequest('Название тега не может быть пустым');
  if (name.length > MAX_NAME) throw badRequest(t('Название тега не длиннее {v0} символов', { v0: MAX_NAME }));
  return name;
}

/** Цвет: '#rrggbb' либо null (без цвета). */
function cleanColor(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'string' || !COLOR_RE.test(raw)) throw badRequest('Цвет тега — в виде #rrggbb');
  return raw.toLowerCase();
}

/**
 * Все теги аккаунта вместе с тем, сколько записей их носит.
 *
 * Счёт — один проход по записям: раскладываем data.tags на строки и
 * группируем. Прежний подзапрос на каждый тег проходил все записи аккаунта
 * заново (182 тега × 58 тыс. записей) и отвечал 22–30 с.
 *
 * Считаем как прежний `data->'tags' ? name`: запись — один раз, сколько бы
 * раз тег в ней ни повторялся; только строковые элементы (и tags-строка
 * вместо массива — `?` её тоже засчитывал), ключи legacy JSON-объекта;
 * удалённые в корзину записи
 * тоже — переименование и удаление тега (ниже) правят и их, а число в
 * настройках говорит именно о том, сколько записей они заденут.
 */
export async function listTags(viewer?: Viewer): Promise<Tag[]> {
  const acc = await accountId();
  // В настройках администратор видит полный объём массовых правок, включая
  // корзину. Остальным — только доступные живые записи (GitLab #182).
  const params: unknown[] = [acc];
  const scope = viewer && viewer.role !== 'owner' && viewer.role !== 'admin'
    ? `AND r.deleted_at IS NULL ${recordReadScopeSql(viewer, params)}` : '';
  const { rows } = await pool.query(
    `WITH used AS (
       SELECT el.v #>> '{}' AS name, COUNT(DISTINCT r.id)::int AS usage
         FROM records r
        CROSS JOIN LATERAL jsonb_array_elements(
                CASE jsonb_typeof(r.data->'tags')
                  WHEN 'array'  THEN r.data->'tags'
                  WHEN 'string' THEN jsonb_build_array(r.data->'tags')
                  WHEN 'object' THEN jsonb_path_query_array(r.data->'tags', '$.keyvalue().key')
                END
              ) AS el(v)
        WHERE r.account_id = $1
          AND jsonb_typeof(el.v) = 'string'
          ${scope}
        GROUP BY 1
     )
     SELECT t.id, t.name, t.color, COALESCE(u.usage, 0) AS usage
       FROM tags t
       LEFT JOIN used u ON u.name = t.name
      WHERE t.account_id = $1
      ORDER BY usage DESC, lower(t.name)`,
    params
  );
  return rows as Tag[];
}

export async function createTag(input: { name: unknown; color?: unknown }): Promise<Tag> {
  const acc = await accountId();
  const name = cleanName(input.name);
  const color = cleanColor(input.color);
  const row = (await pool.query(
    `INSERT INTO tags (account_id, name, color) VALUES ($1,$2,$3)
     ON CONFLICT (account_id, name) DO NOTHING
     RETURNING id, name, color`,
    [acc, name, color]
  )).rows[0] as { id: number; name: string; color: string | null } | undefined;
  if (!row) {
    throw Object.assign(
      new Error(t('Тег «{v0}» уже существует', { v0: name })),
      { status: 409, code: 'tag_exists' }
    );
  }
  return { ...row, usage: 0 };
}

/**
 * Переименовать и перекрасить тег.
 *
 * Переименование идёт и по записям: иначе в справочнике «Фронтенд», а в
 * карточках по-прежнему «Frontend» — то есть переименования не произошло.
 * Если такое имя уже занято, теги сливаются: это ровно то, ради чего
 * переименование и затевают.
 */
export async function updateTag(
  id: number, patch: { name?: unknown; color?: unknown }
): Promise<Tag> {
  const acc = await accountId();
  const current = (await pool.query(
    'SELECT name FROM tags WHERE id = $1 AND account_id = $2', [id, acc]
  )).rows[0] as { name: string } | undefined;
  if (!current) throw Object.assign(new Error('Тег не найден'), { status: 404 });

  const nextName = patch.name === undefined ? current.name : cleanName(patch.name);
  const nextColor = patch.color === undefined ? undefined : cleanColor(patch.color);

  /*
   * Многошаговая правка (записи → слияние дублей → справочник) — только в
   * транзакции: падение между шагами иначе оставляло записи переименованными,
   * а справочник — нет (или наоборот), и счётчики расходились с карточками.
   */
  return tx(async (client) => {
    if (nextName !== current.name) {
      // Записи: старое имя меняем на новое, повторы убираем — после слияния тег
      // мог бы оказаться в списке дважды.
      await client.query(
        `UPDATE records SET data = jsonb_set(data, '{tags}', (
           SELECT COALESCE(jsonb_agg(DISTINCT CASE WHEN v = $2 THEN $3 ELSE v END), '[]'::jsonb)
             FROM jsonb_array_elements_text(data->'tags') v
         ))
         WHERE account_id = $1 AND data->'tags' ? $2`,
        [acc, current.name, nextName]
      );
      // Слияние: если тег с таким именем уже был, оставляем один.
      await client.query(
        'DELETE FROM tags WHERE account_id = $1 AND name = $2 AND id <> $3', [acc, nextName, id]
      );
    }

    const sets: string[] = ['name = $3'];
    const vals: unknown[] = [id, acc, nextName];
    if (nextColor !== undefined) {
      vals.push(nextColor);
      sets.push(`color = $${vals.length}`);
    }
    const row = (await client.query(
      `UPDATE tags SET ${sets.join(', ')} WHERE id = $1 AND account_id = $2
        RETURNING id, name, color`,
      vals
    )).rows[0] as { id: number; name: string; color: string | null } | undefined;
    if (!row) throw Object.assign(new Error('Тег не найден'), { status: 404 });

    const usage = (await client.query(
      `SELECT COUNT(*)::int AS n FROM records WHERE account_id = $1 AND data->'tags' ? $2`,
      [acc, row.name]
    )).rows[0] as { n: number };
    return { ...row, usage: Number(usage.n) };
  });
}

/**
 * Убрать тег из справочника.
 *
 * withRecords=false — записи не трогаем: тег перестаёт предлагаться и терять
 * цвет, но написанное в карточках остаётся. Так безопаснее по умолчанию: из
 * справочника чистят опечатки, а не переписывают историю.
 */
export async function deleteTag(id: number, withRecords: boolean): Promise<{ removedFrom: number }> {
  const acc = await accountId();
  const row = (await pool.query(
    'SELECT name FROM tags WHERE id = $1 AND account_id = $2', [id, acc]
  )).rows[0] as { name: string } | undefined;
  if (!row) throw Object.assign(new Error('Тег не найден'), { status: 404 });

  // Снятие с записей + удаление из справочника — одной транзакцией (см. updateTag).
  return tx(async (client) => {
    let removedFrom = 0;
    if (withRecords) {
      const res = await client.query(
        `UPDATE records SET data = jsonb_set(data, '{tags}', (
           SELECT COALESCE(jsonb_agg(v), '[]'::jsonb)
             FROM jsonb_array_elements_text(data->'tags') v WHERE v <> $2
         ))
         WHERE account_id = $1 AND data->'tags' ? $2`,
        [acc, row.name]
      );
      removedFrom = res.rowCount ?? 0;
    }

    await client.query('DELETE FROM tags WHERE id = $1 AND account_id = $2', [id, acc]);
    return { removedFrom };
  });
}
