// Логотип проекта (GitLab #372).
//
// Картинку к хранению приводит тот же код, что и фото сотрудника
// (normalizeAvatar): JPEG 256×256 до 64 КБ, без EXIF, с проверкой, что файл —
// действительно изображение. Второго разбора картинок не заводим.
//
// Права проверяет маршрут (как у настроек проекта); здесь — только хранение.
import { createHash } from 'node:crypto';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';

const HASH_RE = /^[a-f0-9]{64}$/;

/** Адрес логотипа с версией; null — логотипа нет, в шапке остаётся значок из букв. */
export function projectLogoUrl(projectId: number, hash: string | null | undefined): string | null {
  return hash && HASH_RE.test(hash) ? `/api/projects/${projectId}/logo?v=${hash}` : null;
}

async function assertProject(projectId: number, acc: number): Promise<void> {
  const found = await pool.query(
    `SELECT 1 FROM records r JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id = $1 AND r.account_id = $2 AND ot.key = 'project' AND r.deleted_at IS NULL`, [projectId, acc]);
  if (!found.rowCount) throw Object.assign(new Error('Проект не найден'), { status: 404 });
}

/** Сохранить логотип; строки настроек у проекта может ещё не быть — заводим. */
export async function saveProjectLogo(projectId: number, jpeg: Buffer, actorId: number | null): Promise<{ logoUrl: string | null }> {
  const acc = await accountId();
  await assertProject(projectId, acc);
  const hash = createHash('sha256').update(jpeg).digest('hex');
  await pool.query(
    `INSERT INTO project_code (project_id, account_id, logo_data, logo_hash, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (project_id) DO UPDATE
       SET logo_data = EXCLUDED.logo_data, logo_hash = EXCLUDED.logo_hash,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [projectId, acc, jpeg, hash, actorId]);
  return { logoUrl: projectLogoUrl(projectId, hash) };
}

/** Убрать логотип: в шапке снова значок из букв. Остальные настройки проекта не трогаем. */
export async function removeProjectLogo(projectId: number, actorId: number | null): Promise<{ logoUrl: null }> {
  const acc = await accountId();
  await assertProject(projectId, acc);
  await pool.query(
    `UPDATE project_code SET logo_data = NULL, logo_hash = NULL, updated_by = $3, updated_at = now()
      WHERE project_id = $1 AND account_id = $2`, [projectId, acc, actorId]);
  return { logoUrl: null };
}

/** Картинка логотипа; null — логотипа нет. */
export async function getProjectLogo(projectId: number): Promise<Buffer | null> {
  const acc = await accountId();
  const { rows } = await pool.query<{ logo_data: Buffer | null }>(
    `SELECT pc.logo_data FROM project_code pc
       JOIN records r ON r.id = pc.project_id AND r.account_id = pc.account_id AND r.deleted_at IS NULL
      WHERE pc.project_id = $1 AND pc.account_id = $2`, [projectId, acc]);
  return rows[0]?.logo_data ?? null;
}
