import express, { type NextFunction, type Request, type Response } from 'express';
import { requireRole } from './auth/middleware.js';
import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { t } from '@avateam/shared';

// Справочники (управляемые списки значений). Каркас уже есть в схеме:
//   directories(id, account_id, key UNIQUE per account, name, fields)
//   directory_values(id, directory_id FK ON DELETE CASCADE, value, color, position)
// Переиспользуем таблицу `directories` как именованный список; простые значения
// (значение + цвет + позиция) храним в `directory_values`.
//
// Чтение доступно всем авторизованным (для выбора значений в формах), изменения —
// только owner/admin (requireRole на конкретных роутах).

export const directoriesRouter: express.Router = express.Router();

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

const onlyAdmins = requireRole('owner', 'admin');

// ─────────────────────────────────────────────────────────────────────────
// Типы ответов
// ─────────────────────────────────────────────────────────────────────────

interface DirectoryRow { id: number; name: string; valueCount: number }
interface DirectoryValueRow { id: number; value: number | string; color: string | null; position: number }

// ─────────────────────────────────────────────────────────────────────────
// Хелперы
// ─────────────────────────────────────────────────────────────────────────

/** Прочитать строковое непустое поле из тела запроса. */
function readName(body: unknown, field = 'name'): string {
  if (body && typeof body === 'object' && typeof (body as Record<string, unknown>)[field] === 'string') {
    return ((body as Record<string, unknown>)[field] as string).trim();
  }
  return '';
}

/** Прочитать опциональный цвет (#rrggbb-подобная строка) из тела запроса. */
function readColor(body: unknown): string | null {
  if (body && typeof body === 'object') {
    const raw = (body as Record<string, unknown>).color;
    if (typeof raw === 'string') {
      const c = raw.trim();
      return c.length ? c : null;
    }
  }
  return null;
}

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** Базовый слуг из имени (транслит кириллицы + только [a-z0-9-]). */
function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .split('')
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'dir';
}

/** Уникальный для аккаунта key: слуг имени, при коллизии — с числовым суффиксом. */
async function uniqueKey(acc: number, name: string): Promise<string> {
  const base = slugify(name).slice(0, 48);
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? base : `${base}-${i}`;
    const exists = (await pool.query(
      'SELECT 1 FROM directories WHERE account_id=$1 AND key=$2', [acc, candidate]
    )).rowCount;
    if (!exists) return candidate;
  }
  return `${base}-${Date.now()}`;
}

/** Проверить, что справочник принадлежит текущему аккаунту; иначе 404. */
async function ensureOwned(acc: number, dirId: number): Promise<void> {
  const r = await pool.query(
    'SELECT 1 FROM directories WHERE id=$1 AND account_id=$2', [dirId, acc]
  );
  if (!r.rowCount) throw Object.assign(new Error('Справочник не найден'), { status: 404 });
}

/** Проверить, что значение принадлежит справочнику текущего аккаунта; иначе 404. */
async function ensureValueOwned(acc: number, valueId: number): Promise<void> {
  const r = await pool.query(
    `SELECT 1 FROM directory_values dv
       JOIN directories d ON d.id = dv.directory_id
      WHERE dv.id=$1 AND d.account_id=$2`,
    [valueId, acc]
  );
  if (!r.rowCount) throw Object.assign(new Error('Значение не найдено'), { status: 404 });
}

// ─────────────────────────────────────────────────────────────────────────
// Чтение (все авторизованные роли)
// ─────────────────────────────────────────────────────────────────────────

// Список справочников аккаунта с количеством значений.
directoriesRouter.get('/directories', wrap(async (_req, res) => {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT d.id, d.name,
            (SELECT count(*)::int FROM directory_values v WHERE v.directory_id = d.id) AS "valueCount"
       FROM directories d WHERE d.account_id=$1 ORDER BY d.name, d.id`,
    [acc]
  )).rows as DirectoryRow[];
  res.json(rows);
}));

// Один справочник + его значения (ORDER BY position, id).
directoriesRouter.get('/directories/:id', wrap(async (req, res) => {
  const acc = await accountId();
  const id = Number(req.params.id);
  const head = (await pool.query(
    'SELECT id, name FROM directories WHERE id=$1 AND account_id=$2', [id, acc]
  )).rows[0] as { id: number; name: string } | undefined;
  if (!head) return res.status(404).json({ error: t('Справочник не найден') });
  const values = (await pool.query(
    'SELECT id, value, color, position FROM directory_values WHERE directory_id=$1 ORDER BY position, id',
    [id]
  )).rows as DirectoryValueRow[];
  res.json({ id: head.id, name: head.name, values });
}));

// ─────────────────────────────────────────────────────────────────────────
// Изменения (owner/admin)
// ─────────────────────────────────────────────────────────────────────────

// Создать справочник. key генерируется из имени (NOT NULL + UNIQUE на схеме).
directoriesRouter.post('/directories', onlyAdmins, wrap(async (req, res) => {
  const name = readName(req.body);
  if (!name) return res.status(400).json({ error: t('Нужно название справочника') });
  const acc = await accountId();
  const key = await uniqueKey(acc, name);
  const row = (await pool.query(
    'INSERT INTO directories (account_id, key, name) VALUES ($1,$2,$3) RETURNING id, name',
    [acc, key, name]
  )).rows[0] as { id: number; name: string } | undefined;
  if (!row) throw new Error('Не удалось создать справочник');
  res.status(201).json({ id: row.id, name: row.name, valueCount: 0 });
}));

// Переименовать справочник.
directoriesRouter.patch('/directories/:id', onlyAdmins, wrap(async (req, res) => {
  const name = readName(req.body);
  if (!name) return res.status(400).json({ error: t('Нужно название справочника') });
  const acc = await accountId();
  const id = Number(req.params.id);
  await ensureOwned(acc, id);
  await pool.query('UPDATE directories SET name=$1 WHERE id=$2 AND account_id=$3', [name, id, acc]);
  res.json({ ok: true });
}));

// Удалить справочник (значения уходят каскадом по FK; чистим явно для надёжности).
directoriesRouter.delete('/directories/:id', onlyAdmins, wrap(async (req, res) => {
  const acc = await accountId();
  const id = Number(req.params.id);
  await ensureOwned(acc, id);
  await pool.query('DELETE FROM directory_values WHERE directory_id=$1', [id]);
  await pool.query('DELETE FROM directories WHERE id=$1 AND account_id=$2', [id, acc]);
  res.json({ ok: true });
}));

// Добавить значение в справочник (position = MAX+1).
directoriesRouter.post('/directories/:id/values', onlyAdmins, wrap(async (req, res) => {
  const value = readName(req.body, 'value');
  if (!value) return res.status(400).json({ error: t('Нужно значение') });
  const color = readColor(req.body);
  const acc = await accountId();
  const dirId = Number(req.params.id);
  await ensureOwned(acc, dirId);
  const next = (await pool.query(
    'SELECT COALESCE(MAX(position), -1) + 1 AS pos FROM directory_values WHERE directory_id=$1', [dirId]
  )).rows[0] as { pos: number } | undefined;
  const position = next ? next.pos : 0;
  const row = (await pool.query(
    'INSERT INTO directory_values (directory_id, value, color, position) VALUES ($1,$2,$3,$4) RETURNING id, value, color, position',
    [dirId, value, color, position]
  )).rows[0] as DirectoryValueRow | undefined;
  if (!row) throw new Error('Не удалось добавить значение');
  res.status(201).json(row);
}));

// Править значение (value и/или color). Пустой value игнорируется.
directoriesRouter.patch('/directory-values/:id', onlyAdmins, wrap(async (req, res) => {
  const acc = await accountId();
  const id = Number(req.params.id);
  await ensureValueOwned(acc, id);

  const body = req.body as Record<string, unknown> | undefined;
  const sets: string[] = [];
  const params: unknown[] = [];

  const value = readName(body, 'value');
  if (body && 'value' in (body ?? {}) && value) {
    params.push(value);
    sets.push(`value=$${params.length}`);
  }
  if (body && 'color' in (body ?? {})) {
    params.push(readColor(body));
    sets.push(`color=$${params.length}`);
  }
  if (!sets.length) return res.status(400).json({ error: t('Нечего обновлять') });

  params.push(id);
  const row = (await pool.query(
    `UPDATE directory_values SET ${sets.join(', ')} WHERE id=$${params.length} RETURNING id, value, color, position`,
    params
  )).rows[0] as DirectoryValueRow | undefined;
  if (!row) return res.status(404).json({ error: t('Значение не найдено') });
  res.json(row);
}));

// Удалить значение.
directoriesRouter.delete('/directory-values/:id', onlyAdmins, wrap(async (req, res) => {
  const acc = await accountId();
  const id = Number(req.params.id);
  await ensureValueOwned(acc, id);
  await pool.query('DELETE FROM directory_values WHERE id=$1', [id]);
  res.json({ ok: true });
}));
