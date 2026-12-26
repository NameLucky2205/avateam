import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { ensureRepo, listRepos } from './git/repos.js';
import { linkCommit, recordGitLinks, unlinkCommit, type CommitView } from './git/links.js';
import { isSha, parseGitUrl, sameCommit } from './git/urls.js';
import { catchUpLink } from './git/deployments.js';
import { t } from '@avateam/shared';

/**
 * Ссылки на код в записи, приложенные руками или агентом.
 *
 * Вебхук GitLab связывает коммиты с задачей сам, но связь «задача ↔ код» нужна
 * и там, где вебхука не было: правку принесли из другого репозитория, коммит
 * ушёл до подключения связки, человек хочет приложить ссылку руками. Путь записи
 * один с вебхуком — git_links (GitLab #163): готовая ссылка не хранится, в
 * строке — полный хеш и репозиторий, адрес собирается из его настройки.
 */

const MAX_URL_CHARS = 500;
const MAX_TITLE_CHARS = 200;

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { status: 400 });
}

/** Ссылка на коммит: только http(s) — иначе в карточку попадёт `javascript:`. */
export function validateCommitUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw badRequest('Ссылка на коммит обязательна');
  const raw = value.trim();
  if (raw.length > MAX_URL_CHARS) throw badRequest(t('Ссылка не длиннее {v0} символов', { v0: MAX_URL_CHARS }));
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw badRequest('Ссылка на коммит должна быть адресом вида https://…');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw badRequest('Ссылка на коммит должна начинаться с http:// или https://');
  }
  return parsed.toString();
}

/**
 * Хеш коммита — полный, каким он стоит в адресе (до #167 обрезался до 10 знаков,
 * и ручная ссылка в 7 знаков становилась вторым «коммитом»). Явно заданный
 * главнее, если это тот же коммит — тогда берём более длинный из двух.
 */
export function commitSha(url: string, given: unknown): string {
  const tail = url.split(/[?#]/)[0]!.split('/').filter(Boolean).pop() ?? '';
  const fromUrl = isSha(tail) ? tail.toLowerCase() : null;
  const explicit = typeof given === 'string' && isSha(given) ? given.trim().toLowerCase() : null;
  if (explicit && fromUrl && sameCommit(explicit, fromUrl)) return explicit.length >= fromUrl.length ? explicit : fromUrl;
  if (explicit) return explicit;
  if (fromUrl) return fromUrl;
  throw badRequest('Не удалось определить хеш коммита — укажите sha явно');
}

export interface AttachCommitInput {
  recordId: number;
  /** Адрес коммита. Без него — sha в основном репозитории. */
  url?: unknown;
  sha?: unknown;
  title?: unknown;
  /** Кто приложил: человек или агент (учётка kind='agent' — источник «агент»). */
  actorId: number;
}

interface Actor { label: string | null; isAgent: boolean }

async function actorOf(userId: number): Promise<Actor> {
  const { rows } = await pool.query(
    `SELECT COALESCE(NULLIF(TRIM(name || ' ' || COALESCE(surname, '')), ''), login) AS label, kind
       FROM users WHERE id = $1`, [userId]);
  return { label: (rows[0]?.label as string | undefined) ?? null, isAgent: rows[0]?.kind === 'agent' };
}

async function assertRecord(recordId: number): Promise<void> {
  const acc = await accountId();
  const r = await pool.query('SELECT 1 FROM records WHERE id = $1 AND account_id = $2', [recordId, acc]);
  if (!r.rowCount) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
}

/** Репозиторий и хеш из ввода: адрес — разбор, без адреса — основной репозиторий. */
async function resolveTarget(input: AttachCommitInput): Promise<{ repoId: number; sha: string }> {
  if (input.url !== undefined && input.url !== null && input.url !== '') {
    const url = validateCommitUrl(input.url);
    const parsed = parseGitUrl(url);
    if (!parsed || parsed.kind !== 'commit') {
      throw badRequest('Это не ссылка на коммит: нужен адрес вида https://<сервер>/<группа>/<проект>/-/commit/<хеш>');
    }
    const repo = await ensureRepo(parsed, 'manual');
    return { repoId: repo.id, sha: commitSha(url, input.sha) };
  }
  if (!isSha(input.sha)) throw badRequest('Укажите ссылку на коммит или его хеш');
  const primary = (await listRepos()).find((r) => r.isPrimary);
  if (!primary) throw badRequest('Основной репозиторий не настроен — приложите полную ссылку на коммит');
  return { repoId: primary.id, sha: String(input.sha).trim().toLowerCase() };
}

/** Приложить коммит к записи. Тот же коммит (любой длины хеша) обновляет строку. */
export async function attachCommit(input: AttachCommitInput): Promise<CommitView[]> {
  await assertRecord(input.recordId);
  const { repoId, sha } = await resolveTarget(input);
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, MAX_TITLE_CHARS) : '';
  const actor = await actorOf(input.actorId);
  await linkCommit({
    recordId: input.recordId, repoId, sha, title, author: actor.label,
    agentUserId: actor.isAgent ? input.actorId : null, createdBy: input.actorId,
    source: actor.isAgent ? 'agent' : 'manual',
  });
  // Приложили уже влитый и выложенный коммит — стадия догоняет (GitLab #165).
  await catchUpLink(input.recordId, repoId, sha);
  return (await recordGitLinks(input.recordId)).commits;
}

/** Убрать ссылку. Молчаливого «удалил не то» не будет: нет хеша — 404. */
export async function detachCommit(recordId: number, sha: string): Promise<CommitView[]> {
  await assertRecord(recordId);
  await unlinkCommit(recordId, sha);
  return (await recordGitLinks(recordId)).commits;
}

/** Как подписать приложенную ссылку: имя пользователя, иначе логин. */
export async function userLabel(userId: number): Promise<string | null> {
  return (await actorOf(userId)).label;
}
