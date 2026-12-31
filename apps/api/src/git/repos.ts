// Репозитории кода аккаунта (git_repos, миграция 0240; GitLab #162, #163).
//
// Здесь — одна настройка на репозиторий: где он живёт (адрес сервера + путь
// проекта), его id в GitLab, основная ветка и секреты вебхука. Ссылки на коммиты
// и MR строятся отсюда (urls.ts), поэтому переезд сервера — правка одной строки.
//
// Прежние адреса того же кода — git_repo_aliases: ссылка, вставленная со
// старым адресом, узнаётся как ссылка на основной репозиторий.
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { decryptSecret, encryptSecret } from '../security/crypto.js';
import { log } from '../logger.js';
import { normalizeBaseUrl, type GitProvider, type RepoLocation } from './urls.js';
import { parseSecretList } from './signature.js';

const lg = log('git');

export interface GitRepo extends RepoLocation {
  id: number;
  externalId: number | null;
  defaultBranch: string | null;
  title: string;
  isPrimary: boolean;
  hasSigningSecret: boolean;
  hasToken: boolean;
}

interface RepoRow {
  id: string | number;
  provider: GitProvider;
  base_url: string;
  project_path: string;
  external_id: string | number | null;
  default_branch: string | null;
  title: string;
  is_primary: boolean;
  signing_secret_enc: string;
  token_secret_enc: string;
}

const COLS = `id, provider, base_url, project_path, external_id, default_branch, title, is_primary,
              signing_secret_enc, token_secret_enc`;

function toRepo(r: RepoRow): GitRepo {
  return {
    id: Number(r.id),
    provider: r.provider,
    baseUrl: r.base_url,
    projectPath: r.project_path,
    externalId: r.external_id == null ? null : Number(r.external_id),
    defaultBranch: r.default_branch,
    title: r.title,
    isPrimary: r.is_primary,
    hasSigningSecret: !!r.signing_secret_enc,
    hasToken: !!r.token_secret_enc,
  };
}

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { status: 400 });
}

export async function listRepos(): Promise<GitRepo[]> {
  const acc = await accountId();
  const { rows } = await pool.query<RepoRow>(
    `SELECT ${COLS} FROM git_repos WHERE account_id = $1 ORDER BY is_primary DESC, lower(base_url), lower(project_path)`, [acc]);
  return rows.map(toRepo);
}

export async function getRepo(id: number): Promise<GitRepo | null> {
  const acc = await accountId();
  const { rows } = await pool.query<RepoRow>(`SELECT ${COLS} FROM git_repos WHERE id = $1 AND account_id = $2`, [id, acc]);
  return rows[0] ? toRepo(rows[0]) : null;
}

/** Репозиторий по адресу — свой или прежний (псевдоним). */
export async function findRepoByLocation(baseUrl: string, projectPath: string): Promise<GitRepo | null> {
  const acc = await accountId();
  // Свой адрес главнее псевдонима: старый адрес бывает и строкой (коммиты,
  // которых нет в новом месте, 0242), и псевдонимом нового.
  const { rows } = await pool.query<RepoRow>(
    `SELECT * FROM (
       SELECT ${COLS}, 0 AS prio FROM git_repos
        WHERE account_id = $1 AND lower(base_url) = lower($2) AND lower(project_path) = lower($3)
       UNION ALL
       SELECT ${COLS.split(',').map((c) => `r.${c.trim()}`).join(', ')}, 1 AS prio
         FROM git_repo_aliases a JOIN git_repos r ON r.id = a.repo_id
        WHERE a.account_id = $1 AND lower(a.base_url) = lower($2) AND lower(a.project_path) = lower($3)
     ) x ORDER BY prio LIMIT 1`,
    [acc, baseUrl, projectPath]);
  return rows[0] ? toRepo(rows[0]) : null;
}

/** Найти репозиторий по адресу или завести новый (ссылка из другого репозитория). */
export async function ensureRepo(loc: RepoLocation, origin: 'manual' | 'webhook'): Promise<GitRepo> {
  const found = await findRepoByLocation(loc.baseUrl, loc.projectPath);
  if (found) return found;
  const acc = await accountId();
  await pool.query(
    `INSERT INTO git_repos (account_id, provider, base_url, project_path, title, origin)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
    [acc, loc.provider, loc.baseUrl, loc.projectPath, loc.projectPath.split('/').pop() ?? '', origin]);
  const again = await findRepoByLocation(loc.baseUrl, loc.projectPath);
  if (!again) throw new Error('Не удалось завести репозиторий');
  return again;
}

/** Проект GitLab из тела вебхука — то, что нужно, чтобы узнать репозиторий. */
export interface GitlabProjectInfo {
  id?: number;
  web_url?: string;
  path_with_namespace?: string;
  default_branch?: string;
  name?: string;
}

function locationOfProject(p: GitlabProjectInfo): RepoLocation | null {
  if (!p.web_url || !p.path_with_namespace) return null;
  let host: URL;
  try { host = new URL(p.web_url); } catch { return null; }
  const baseUrl = normalizeBaseUrl(`${host.protocol}//${host.host}`);
  if (!baseUrl) return null;
  return { provider: 'gitlab', baseUrl, projectPath: p.path_with_namespace };
}

/**
 * Репозиторий, о котором говорит тело вебхука, — без создания. Нужен до
 * проверки подписи: секрет может быть свой у репозитория. Тело ещё не
 * проверено, поэтому найденная строка — только кандидат: чужой проект с
 * поддельным id подпись всё равно не пройдёт.
 */
export async function candidateRepo(project: GitlabProjectInfo | undefined): Promise<GitRepo | null> {
  if (!project) return null;
  const acc = await accountId();
  if (Number.isSafeInteger(project.id)) {
    const { rows } = await pool.query<RepoRow>(
      `SELECT ${COLS} FROM git_repos WHERE account_id = $1 AND provider = 'gitlab' AND external_id = $2 LIMIT 1`,
      [acc, project.id]);
    if (rows[0]) return toRepo(rows[0]);
  }
  const loc = locationOfProject(project);
  return loc ? findRepoByLocation(loc.baseUrl, loc.projectPath) : null;
}

/**
 * Репозиторий подлинного события: найденный или заведённый. Id в GitLab и
 * основную ветку дописываем, если их не было, — по ним считаются выкладки.
 */
export async function repoOfVerifiedEvent(project: GitlabProjectInfo | undefined): Promise<GitRepo | null> {
  if (!project) return null;
  let repo = await candidateRepo(project);
  if (!repo) {
    const loc = locationOfProject(project);
    if (!loc) return null;
    repo = await ensureRepo(loc, 'webhook');
  }
  const extId = Number.isSafeInteger(project.id) ? project.id! : null;
  const branch = typeof project.default_branch === 'string' && project.default_branch ? project.default_branch.slice(0, 250) : null;
  if ((extId != null && repo.externalId == null) || (branch && !repo.defaultBranch)) {
    const acc = await accountId();
    await pool.query(
      `UPDATE git_repos SET external_id = COALESCE(external_id, $3), default_branch = COALESCE(default_branch, $4), updated_at = now()
        WHERE id = $1 AND account_id = $2`,
      [repo.id, acc, extId, branch]);
    repo = { ...repo, externalId: repo.externalId ?? extId, defaultBranch: repo.defaultBranch ?? branch };
  }
  return repo;
}

/** Секреты вебхука: свои у репозитория плюс общие из окружения (ротация — списком). */
export async function webhookSecrets(repo: GitRepo | null): Promise<{ signing: string[]; tokens: string[] }> {
  const signing = parseSecretList(process.env.GITLAB_WEBHOOK_SIGNING_TOKEN);
  const tokens = parseSecretList(process.env.GITLAB_WEBHOOK_TOKEN);
  if (!repo || (!repo.hasSigningSecret && !repo.hasToken)) return { signing, tokens };
  const acc = await accountId();
  const { rows } = await pool.query<{ signing_secret_enc: string; token_secret_enc: string }>(
    'SELECT signing_secret_enc, token_secret_enc FROM git_repos WHERE id = $1 AND account_id = $2', [repo.id, acc]);
  const row = rows[0];
  const own = (enc: string | undefined): string[] => {
    if (!enc) return [];
    try { return parseSecretList(decryptSecret(enc)); } catch (err) {
      // Ключ шифрования сменили — секрет потерян, его перевводят (security.md).
      lg.error({ err, repoId: repo.id }, 'секрет вебхука репозитория не расшифровывается');
      return [];
    }
  };
  return { signing: [...own(row?.signing_secret_enc), ...signing], tokens: [...own(row?.token_secret_enc), ...tokens] };
}

export interface RepoPatch {
  baseUrl?: string;
  projectPath?: string;
  defaultBranch?: string | null;
  title?: string;
  isPrimary?: boolean;
  /** null — снять; строка — заменить. Секреты наружу не отдаются никогда. */
  signingSecret?: string | null;
  token?: string | null;
}

const PATH_RE = /^[\w.-]+(?:\/[\w.-]+)+$/;

/** Правка настройки репозитория (владелец и администратор — проверка в маршруте). */
export async function updateRepo(id: number, patch: RepoPatch): Promise<GitRepo> {
  if (patch.signingSecret && !/^(whsec_)?[A-Za-z0-9+/=]{16,}$/.test(patch.signingSecret.trim())) {
    throw badRequest('Signing token GitLab начинается с whsec_ — скопируйте его целиком');
  }
  const acc = await accountId();
  // undefined — не трогать (NULL → COALESCE оставит прежнее), '' — снять, строка — зашифровать.
  const enc = (v: string | null | undefined): string | null =>
    v === undefined ? null : (v ? encryptSecret(v.trim()) : '');
  try {
    return await tx(async (db) => {
      if (patch.isPrimary) {
        // Сериализуем смену основного репозитория в рамках аккаунта (#647), чтобы
        // два параллельных isPrimary: true не сталкивались на uq_git_repos_primary.
        await db.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('git_repos_primary:' || $1::text, 0))",
          [acc],
        );
      }
      const curRow = (await db.query<RepoRow>(
        `SELECT ${COLS} FROM git_repos WHERE id = $1 AND account_id = $2 FOR UPDATE`,
        [id, acc],
      )).rows[0];
      if (!curRow) throw Object.assign(new Error('Репозиторий не найден'), { status: 404 });
      const cur = toRepo(curRow);
      const baseUrl = patch.baseUrl === undefined ? cur.baseUrl : normalizeBaseUrl(patch.baseUrl);
      if (!baseUrl) throw badRequest('Адрес сервера — вида https://git.example.ru, без пути');
      const projectPath = patch.projectPath === undefined ? cur.projectPath : patch.projectPath.trim().replace(/^\/+|\/+$/g, '');
      if (!PATH_RE.test(projectPath)) throw badRequest('Путь проекта — вида группа/проект');

      if (patch.isPrimary) {
        await db.query('UPDATE git_repos SET is_primary = false WHERE account_id = $1 AND id <> $2 AND is_primary', [acc, id]);
      }
      const updated = await db.query<RepoRow>(
        `UPDATE git_repos
            SET base_url = $3, project_path = $4,
                default_branch = $5, title = $6,
                is_primary = COALESCE($7::boolean, is_primary),
                signing_secret_enc = COALESCE($8::text, signing_secret_enc),
                token_secret_enc = COALESCE($9::text, token_secret_enc),
                updated_at = now()
          WHERE id = $1 AND account_id = $2
          RETURNING ${COLS}`,
        [id, acc, baseUrl, projectPath,
          patch.defaultBranch === undefined ? cur.defaultBranch : (patch.defaultBranch?.trim() || null),
          patch.title === undefined ? cur.title : patch.title.trim().slice(0, 200),
          patch.isPrimary ?? null, enc(patch.signingSecret), enc(patch.token)]);
      if (!updated.rows[0]) throw Object.assign(new Error('Репозиторий не найден'), { status: 404 });
      return toRepo(updated.rows[0]);
    });
  } catch (e) {
    const pgErr = e as { code?: string; constraint?: string };
    if (pgErr.code === '23505') {
      const msg = pgErr.constraint === 'uq_git_repos_primary'
        ? 'Не удалось сменить основной репозиторий — повторите попытку'
        : 'Такой репозиторий уже есть';
      throw Object.assign(new Error(msg), { status: 409 });
    }
    throw e;
  }
}
