// GET /api/tags отвечал на боевом 22–30 с: счётчик usage был подзапросом на
// каждый тег, и каждый проходил все записи аккаунта. Теперь счёт одним
// проходом — проверяем на живой базе, что числа и порядок те же, что давал
// прежний запрос: повтор тега в записи, число вместо строки, tags-строка
// вместо массива, запись в корзине, чужой аккаунт.
import { expect, it } from 'vitest';
import { pool, bypassConnect, runWithAccount } from '../db.js';
import { listTags, type Tag } from '../tags.js';

const SLOW = { timeout: 60000 };

/** Прежний запрос listTags — эталон подсчёта. */
const OLD_LIST_TAGS = `
  SELECT t.id, t.name, t.color,
         (SELECT COUNT(*)::int FROM records r
           WHERE r.account_id = t.account_id
             AND r.data->'tags' ? t.name) AS usage
    FROM tags t
   WHERE t.account_id = $1
   ORDER BY usage DESC, lower(t.name)`;

/** Порядок — по ключу сортировки: у тегов «X» и «x» он одинаков, и их взаимный порядок не задан. */
const sortKeys = (tags: Tag[]) => tags.map((t) => [Number(t.usage), t.name.toLowerCase()]);
const byId = (tags: Tag[]) => [...tags].sort((a, b) => Number(a.id) - Number(b.id));

it('usage тегов одним проходом совпадает с прежним подсчётом', async () => {
  const c = await bypassConnect();
  const original = pool.query;
  pool.query = c.query.bind(c) as typeof pool.query;
  try {
    await c.query('BEGIN');
    const p = `tagsusage${Date.now()}-`;
    const other = Number((await c.query(
      'INSERT INTO accounts (name) VALUES ($1) RETURNING id', [`${p}other`]
    )).rows[0].id);

    const tag = (acc: number, name: string) => c.query(
      'INSERT INTO tags (account_id, name) VALUES ($1, $2) ON CONFLICT (account_id, name) DO NOTHING', [acc, name]
    );
    for (const name of ['a', 'b', 'trash', 'unused', 'num', 'object']) await tag(1, p + name);
    await tag(other, p + 'a');

    const rec = async (acc: number, data: unknown, deleted = false) => c.query(
      `INSERT INTO records (account_id, object_type_id, title, data, deleted_at)
       VALUES ($1, (SELECT id FROM object_types WHERE account_id = 1 ORDER BY id LIMIT 1), $2, $3::jsonb,
               CASE WHEN $4 THEN now() END)`,
      [acc, p, JSON.stringify(data), deleted]
    );
    await rec(1, { tags: [p + 'a', p + 'a', p + 'b'] }); // повтор в одной записи — одна запись
    await rec(1, { tags: [p + 'a'] });
    await rec(1, { tags: p + 'a' });                     // строка вместо массива
    await rec(1, { tags: [p + 'b', 5, null, { [p + 'num']: 1 }] }); // нестроковые элементы не в счёт
    await rec(1, { tags: { [p + 'object']: null, [p + 'num']: 5 } }); // ? проверяет ключи объекта
    await rec(1, { tags: [p + 'trash'] }, true);         // в корзине — считается
    await rec(1, { tags: null });
    await rec(1, {});
    await rec(other, { tags: [p + 'a', p + 'unused'] }); // чужой аккаунт — не в счёт

    const old = (await c.query(OLD_LIST_TAGS, [1])).rows as Tag[];
    const fresh = await runWithAccount(1, () => listTags());

    expect(byId(fresh)).toEqual(byId(old));
    expect(sortKeys(fresh)).toEqual(sortKeys(old));

    const usage = Object.fromEntries(fresh.filter((t) => t.name.startsWith(p)).map((t) => [t.name.slice(p.length), t.usage]));
    expect(usage).toEqual({ a: 3, b: 2, trash: 1, unused: 0, num: 1, object: 1 });
  } finally {
    await c.query('ROLLBACK');
    pool.query = original;
    c.release();
  }
}, SLOW.timeout);
