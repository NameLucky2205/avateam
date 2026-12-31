// Связка GitLab → AVATEAM: коммит уехал — задача в ERP об этом знает.
//
// Что делает: по ссылке в сообщении коммита или merge request находит запись,
// пишет в её ленту, что именно сделано и каким коммитом, и — если перед ссылкой
// стоял глагол «closes/чинит» — переводит задачу дальше по процессу.
//
// Переводим в «На проверке», а не в «Выполнена», намеренно: по нашему же
// правилу закрывает не тот, кто делал. Автор коммита довёл задачу до проверки,
// подтверждает человек или второй агент.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { addComment, setStatus } from '../records.js';
import { refsOfCommit, parseTaskRefs, type TaskRef } from './gitlab-refs.js';
import { canMoveForward } from './gitlab-mr-rules.js';
import { log } from '../logger.js';
import { projectTaskKeys } from '../dev/project-key.js';
import type { GitRepo } from '../git/repos.js';
import { linkBranch, linkCommit, markLanded, markNotified } from '../git/links.js';
import { buildGitUrl } from '../git/urls.js';
import { deploySchemeOfRecord } from '../dev/deploy-scheme.js';
import { columnIsPast, commitStatusByScheme, isReleaseCommit, stageBranches, stageIndexByBranch } from '../dev/deploy-scheme-rules.js';
import { arrivedBefore, columnStageOfRecord, isOutdated, type CodeFact } from '../dev/status-by-code.js';

const lg = log('gitlab');

/** Статус, в который уезжает задача после «closes» — не «Выполнена». */
export const STATUS_AFTER_FIX = 'review';
/** Статус для задачи, по которой просто идёт работа. */
export const STATUS_IN_PROGRESS = 'in_progress';

export interface GitlabCommit {
  id: string;
  title?: string;
  message?: string;
  url?: string;
  author?: { name?: string; email?: string };
}

export interface GitlabPushEvent {
  object_kind: 'push';
  ref?: string;
  before?: string;
  after?: string;
  project?: { name?: string; web_url?: string; default_branch?: string };
  user_username?: string;
  user_email?: string;
  commits?: GitlabCommit[];
}

export interface ApplyResult {
  /** Затронутые записи и что с ними стало — для ответа вебхуку и логов. */
  touched: Array<{ recordId: number; ref: string; commented: boolean; statusTo: string | null }>;
  skipped: number;
}

/**
 * Автор события в ERP: сначала по e-mail, затем по логину GitLab.
 *
 * Порядок именно такой, и это проверено на живом коммите: пушить может бот CI
 * или групповой токен, поэтому логин пушера врёт, а почта в коммите указывает
 * на того, кто действительно писал код. Логин остаётся запасным путём — у
 * merge request почты нет, есть только пользователь GitLab.
 */
export async function actorOf(username?: string, email?: string): Promise<number> {
  const acc = await accountId();
  const mail = (email ?? '').trim().toLowerCase();
  if (mail) {
    const r = await pool.query('SELECT id FROM users WHERE lower(email) = $1 AND account_id = $2', [mail, acc]);
    const id = r.rows[0]?.id as number | undefined;
    if (id) return id;
  }
  const login = (username ?? '').trim().toLowerCase();
  if (login) {
    const r = await pool.query('SELECT id FROM users WHERE lower(login) = $1 AND account_id = $2', [login, acc]);
    const id = r.rows[0]?.id as number | undefined;
    if (id) return id;
  }
  return integrationActor();
}

/**
 * Подпись события, автор которого в ERP не найден: бот интеграции «gitlab-bot»
 * (миграция 0240), а не пользователь с id 1 (GitLab #162). На базе, где миграция
 * прошла до появления аккаунта, бота заводим здесь же — тем же описанием.
 */
export async function integrationActor(): Promise<number> {
  const acc = await accountId();
  const find = async (): Promise<number | null> => {
    const r = await pool.query(
      `SELECT id FROM users WHERE account_id = $1 AND login = 'gitlab-bot' AND kind = 'agent' AND status = 'active'`, [acc]);
    return r.rows[0]?.id != null ? Number(r.rows[0].id) : null;
  };
  const found = await find();
  if (found) return found;
  let gitlabHost = 'gitlab';
  const rawGitlabUrl = (process.env.GITLAB_URL || '').trim();
  if (rawGitlabUrl) {
    try { gitlabHost = new URL(rawGitlabUrl).host || 'gitlab'; } catch { /* fallback */ }
  }
  await pool.query(
    `INSERT INTO users (account_id, login, name, kind, role, description, agent_host, agent_model)
     VALUES ($1, 'gitlab-bot', 'GitLab', 'agent', 'member',
             'Бот интеграции GitLab: подписывает коммиты, MR, пайплайны и выкладки, автор которых не найден в ERP.',
             $2, 'вебхук GitLab')
     ON CONFLICT (account_id, login) DO NOTHING`, [acc, gitlabHost]);
  const created = await find();
  if (created) return created;
  // Бота заблокировали руками — подписывает владелец аккаунта (tracker.md).
  const owner = await pool.query(
    `SELECT id FROM users WHERE account_id = $1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`, [acc]);
  if (owner.rows[0]?.id == null) throw new Error('Некому подписать событие GitLab: бот заблокирован, владельца нет');
  return Number(owner.rows[0].id);
}

/** Запись по ссылке: #id — напрямую, TASK-n — по метке переноса с доски. */
export async function resolveRef(ref: TaskRef): Promise<number | null> {
  const acc = await accountId();
  if (ref.recordId != null) {
    // Только задачи: «#53362» в коммите писал комментарий и в договор, и
    // любой коммит мог сменить статус чужой записи (аудит 16.10.2026).
    const r = await pool.query(
      `SELECT r.id FROM records r JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.id = $1 AND r.account_id = $2 AND ot.key = 'task' AND r.deleted_at IS NULL`, [ref.recordId, acc]);
    return (r.rows[0]?.id as number | undefined) ?? null;
  }
  if (ref.backlogId) {
    // Те же ограничения, что и для #id: только живые задачи (без корзины и других типов, #581).
    const r = await pool.query(
      `SELECT r.id FROM records r JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.account_id = $1 AND r.data->>'_backlogId' = $2
          AND ot.key = 'task' AND r.deleted_at IS NULL
        ORDER BY r.id LIMIT 1`,
      [acc, ref.backlogId],
    );
    return (r.rows[0]?.id as number | undefined) ?? null;
  }
  return null;
}

/** Этот коммит уже отражён в ленте записи? Вебхук GitLab повторяет доставку. */
async function alreadyLogged(recordId: number, sha: string): Promise<boolean> {
  const r = await pool.query(
    `SELECT 1 FROM record_actions WHERE record_id = $1 AND text LIKE $2 LIMIT 1`,
    [recordId, `%${sha.slice(0, 10)}%`]
  );
  return (r.rowCount ?? 0) > 0;
}

export const esc = (s: unknown): string => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Тело коммита без служебных строк.
 *
 * В ленту падало сообщение целиком — вместе со «closes TASK-198» и подписью
 * соавтора. Человеку это не нужно: связь и так видна, а суть тонет.
 */
function cleanBody(message: string): string {
  return (message || '')
    .split('\n')
    .slice(1)
    .filter((line) => !/^\s*(closes|close|fixes|fix|resolves|закрывает|чинит)\b/i.test(line))
    .filter((line) => !/^\s*Co-Authored-By:/i.test(line))
    .join('\n')
    .trim();
}

/**
 * Кто на самом деле делал правку.
 *
 * Коммиты уходят с машины владельца и подписаны им, а работу вёл агент — в
 * задаче это было не видно, и «кто что сделал» приходилось выяснять по памяти.
 * Соавтор в сообщении коммита и есть исполнитель: показываем его отдельно.
 */
function coAuthor(message: string): string | null {
  const m = /^\s*Co-Authored-By:\s*(.+?)\s*(?:<[^>]*>)?\s*$/im.exec(message || '');
  return m?.[1]?.trim() || null;
}

/**
 * Учётная запись агента из строки `Agent: claude-dev` в сообщении коммита.
 *
 * Коммит подписан человеком — это правда, работа шла на его машине и под его
 * ключом к GitLab. Но если код писал агент, то и в ленте задачи перевод «на
 * проверку» должен стоять от его имени: иначе выходит, что задачи закрывает
 * человек, который их не трогал. По `Co-Authored-By` учётку не найти — там
 * название модели и общий адрес Anthropic, одинаковый у всех агентов. Поэтому
 * логин называется прямо: он же стоит на ключе MCP, которым агент отчитывается.
 */
export function agentLogin(message: string): string | null {
  const m = /^\s*(?:Agent|Агент):\s*([a-z0-9][a-z0-9._-]{0,63})\s*$/im.exec(message || '');
  return m?.[1]?.toLowerCase() ?? null;
}

/** Автор коммита в ERP: агент из строки `Agent:`, иначе подписавший человек. */
async function commitActor(ev: GitlabPushEvent, c: GitlabCommit): Promise<{ actor: number; agentUserId: number | null }> {
  const login = agentLogin(c.message || '');
  if (login) {
    const acc = await accountId();
    // Только учётка-агент: строка «Agent: admin» в сообщении коммита не должна
    // подписывать работу именем человека (аудит 16.10.2026).
    const r = await pool.query(
      `SELECT id FROM users WHERE lower(login) = $1 AND account_id = $2 AND kind = 'agent'`, [login, acc]
    );
    const id = r.rows[0]?.id as number | undefined;
    if (id) return { actor: Number(id), agentUserId: Number(id) };
    lg.warn({ login, sha: c.id?.slice(0, 10) }, 'в коммите назван агент, которого нет в ERP');
  }
  return { actor: await actorOf(ev.user_username, c.author?.email || ev.user_email), agentUserId: null };
}

function commitComment(c: GitlabCommit, projectName: string, branch: string, resolving: boolean, url: string | null): string {
  const sha = c.id.slice(0, 10);
  const title = (c.title || c.message || '').split('\n')[0]!.trim();
  const body = cleanBody(c.message || '');
  const who = c.author?.name || c.author?.email || '';
  const agent = coAuthor(c.message || '');
  const link = url ? `<a href="${esc(url)}"><code>${esc(sha)}</code></a>` : `<code>${esc(sha)}</code>`;
  return [
    `<p><strong>${resolving ? 'Готово в коде' : 'Коммит по задаче'}</strong></p>`,
    `<p>${esc(title)}</p>`,
    body ? `<p>${esc(body).replace(/\n/g, '<br>')}</p>` : '',
    `<p>${link} · ${esc(projectName)} · ветка <code>${esc(branch)}</code>${who ? ` · ${esc(who)}` : ''}`
      + `${agent ? ` · работал ${esc(agent)}` : ''}</p>`,
  ].filter(Boolean).join('');
}

/** Связь с кодом, которую запоминает событие: коммит или MR (мr — #164). */
export interface CommitLinkPlan {
  sha: string;
  title: string;
  author: string | null;
  agent: string | null;
  agentUserId: number | null;
}

/** Контекст события из журнала: репозиторий (для связей и ссылок) и номер события. */
export interface GitEventContext {
  repo: GitRepo | null;
  eventId: number | null;
}

/**
 * Сдвинуть задачу вперёд — строго вперёд («Назад — только руками», #164, #355):
 * закрытая задача (done/cancelled/active=false) не трогается, откат на статус с
 * меньшим или равным порядком (position) запрещён. Переход — служебный (system):
 * граф статусов писан для людей, а запрет тихо терял смену статуса по коммиту/MR.
 *
 * fact — только у проекта со схемой выкладки (GitLab #384): что случилось с кодом. С
 * ним событие не спорит и с человеком: не двигает задачу, которую вернули назад позже
 * этого факта или поставили в колонку дальше. Без fact — прежнее поведение.
 */
export async function moveForward(recordId: number, want: string | null, actor: number, fact?: CodeFact | null): Promise<string | null> {
  if (!want) return null;
  const acc = await accountId();
  const row = (await pool.query<{
    cur_key: string | null;
    cur_pos: number | null;
    cur_active: boolean | null;
    want_key: string | null;
    want_pos: number | null;
    want_active: boolean | null;
  }>(
    `SELECT cs.key AS cur_key, cs.position AS cur_pos, cs.active AS cur_active,
            ws.key AS want_key, ws.position AS want_pos, ws.active AS want_active
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses cs ON cs.id = r.status_id
       LEFT JOIN statuses ws ON ws.status_set_id = ot.status_set_id
                            AND ws.key = $2
                            AND COALESCE(ws.archived, false) = false
      WHERE r.id = $1 AND r.account_id = $3 AND r.deleted_at IS NULL`,
    [recordId, want, acc],
  )).rows[0];
  if (!row || !row.want_key) return null;
  const current = row.cur_key != null
    ? { key: row.cur_key, position: Number(row.cur_pos ?? 0), active: row.cur_active !== false }
    : null;
  const target = { key: row.want_key, position: Number(row.want_pos ?? 0), active: row.want_active !== false };
  if (!canMoveForward(current, target)) return null;
  if (fact && (columnIsPast(await columnStageOfRecord(recordId), want) || await isOutdated(recordId, fact))) return null;
  try {
    await setStatus(recordId, want, actor, { system: true, ...(fact ? { byColumnStage: true } : {}) });
    return want;
  } catch (e) {
    // Статуса нет в наборе типа — комментарий важнее.
    lg.warn({ err: e, recordId, want }, 'смена статуса по событию GitLab не прошла');
    return null;
  }
}

export async function applyToRecord(
  recordId: number, ref: TaskRef, html: string, actor: number, ctx: GitEventContext, commit: CommitLinkPlan | null, branch: string,
): Promise<{ commented: boolean; statusTo: string | null }> {
  let linkId: number | null = null;
  // Что считать «На проверке», решает схема выкладки проекта; без неё — как всегда.
  const scheme = ctx.repo ? await deploySchemeOfRecord(recordId) : null;
  const fact: CodeFact | null = scheme ? {
    eventId: ctx.eventId, ...(commit && isReleaseCommit(scheme, commit.title) ? { carries: { branches: stageBranches(scheme) } } : {}),
  } : null;
  if (commit && ctx.repo) {
    const link = await linkCommit({
      recordId, repoId: ctx.repo.id, sha: commit.sha, title: commit.title, author: commit.author,
      agent: commit.agent, agentUserId: commit.agentUserId, createdBy: actor, source: 'webhook',
      resolving: ref.resolving,
    });
    // Тот же коммит уже прошёл (push в ветку, потом слияние в основную) — молчим.
    // Статус же по схеме ждёт именно этого: коммит доехал до ветки первого этапа.
    // Дальше первого не смотрим — иначе слияние в прод вернуло бы «На проверке»
    // задаче, которую после теста отправили на доработку.
    if (link.notified) {
      const arrived = ref.resolving && scheme?.reviewOn === 'merged' && stageIndexByBranch(scheme, ctx.repo.id, branch) === 0
        && !(await arrivedBefore(ctx.repo.id, branch, commit.sha, ctx.eventId));
      return { commented: false, statusTo: arrived ? await moveForward(recordId, STATUS_AFTER_FIX, actor, fact) : null };
    }
    linkId = link.id;
  } else if (commit && (await alreadyLogged(recordId, commit.sha))) {
    return { commented: false, statusTo: null };
  }

  await addComment(recordId, html, actor, { html, system: true });
  if (linkId != null) await markNotified(linkId);

  const want = ref.resolving
    ? (scheme ? commitStatusByScheme(scheme, ctx.repo!.id, branch) : STATUS_AFTER_FIX)
    : ref.referenceOnly ? null : STATUS_IN_PROGRESS;
  return { commented: true, statusTo: await moveForward(recordId, want, actor, fact) };
}

/** Ссылка на коммит — из настройки репозитория; без неё — что прислал GitLab. */
function commitUrl(ctx: GitEventContext, c: GitlabCommit): string | null {
  return ctx.repo && /^[0-9a-f]{7,40}$/i.test(c.id) ? buildGitUrl(ctx.repo, 'commit', c.id) : (c.url ?? null);
}

const ZERO_SHA = /^0+$/;

/**
 * Ключ задачи в имени ветки (GitLab #164): feature/AVA-60408-описание. Ветка
 * запоминается в задаче, о новой — строка в ленте и «Новая» → «В работе»;
 * коммиты ветки без своей ссылки привязываются к задаче молча — по ним
 * найдутся пайплайн и выкладка.
 */
async function handleBranchKeys(
  ev: GitlabPushEvent, ctx: GitEventContext, branch: string, project: string, out: ApplyResult,
  projectKeys: readonly string[] = [],
): Promise<void> {
  const refs = parseTaskRefs(branch, projectKeys).filter((r) => r.recordId != null);
  if (!refs.length || !ctx.repo || ZERO_SHA.test(ev.after ?? '')) return;
  const actor = await actorOf(ev.user_username, ev.user_email);
  for (const ref of refs) {
    const recordId = await resolveRef({ ...ref, resolving: false });
    if (!recordId) { out.skipped++; continue; }
    const link = await linkBranch({ recordId, repoId: ctx.repo.id, branch, author: ev.user_username ?? null, createdBy: actor });
    for (const c of ev.commits ?? []) {
      if (!/^[0-9a-f]{7,40}$/i.test(c.id)) continue;
      await linkCommit({
        recordId, repoId: ctx.repo.id, sha: c.id, title: (c.title || c.message || '').split('\n')[0]!.trim(),
        author: c.author?.name ?? null, agent: coAuthor(c.message || ''), createdBy: actor, source: 'webhook',
      });
    }
    if (link.notified) continue;
    const url = buildGitUrl(ctx.repo, 'branch', branch);
    const html = `<p><strong>Ветка по задаче</strong> — <a href="${esc(url)}"><code>${esc(branch)}</code></a> · ${esc(project)}`
      + `${ev.user_username ? ` · ${esc(ev.user_username)}` : ''}</p>`;
    await addComment(recordId, html, actor, { html, system: true });
    await markNotified(link.id);
    const fact = (await deploySchemeOfRecord(recordId)) ? { eventId: ctx.eventId } : null;
    out.touched.push({ recordId, ref: ref.raw, commented: true, statusTo: await moveForward(recordId, STATUS_IN_PROGRESS, actor, fact) });
  }
}

export async function handlePush(ev: GitlabPushEvent, ctx: GitEventContext = { repo: null, eventId: null }): Promise<ApplyResult> {
  const out: ApplyResult = { touched: [], skipped: 0 };
  const branch = (ev.ref ?? '').replace('refs/heads/', '');
  const project = ev.project?.name ?? 'GitLab';
  // Теги и удаление ветки задачам ничего не говорят.
  if (!(ev.ref ?? '').startsWith('refs/heads/')) return out;

  // Ключи проектов аккаунта: «KZ-60408» в коммите и ветке — та же задача, что «AVA-60408».
  const projectKeys = await projectTaskKeys();

  for (const c of ev.commits ?? []) {
    const refs = refsOfCommit(c, projectKeys);
    if (!refs.length) { out.skipped++; continue; }
    // Автор коммита важнее того, кто нажал push: пушить может бот CI или
    // групповой токен, а в ленте задачи должен стоять написавший код.
    const { actor, agentUserId } = await commitActor(ev, c);
    for (const ref of refs) {
      const recordId = await resolveRef(ref);
      if (!recordId) { out.skipped++; continue; }
      const res = await applyToRecord(recordId, ref, commitComment(c, project, branch, ref.resolving, commitUrl(ctx, c)), actor, ctx, {
        sha: c.id,
        title: (c.title || c.message || '').split('\n')[0]!.trim(),
        author: c.author?.name ?? null,
        agent: coAuthor(c.message || ''),
        agentUserId,
      }, branch);
      out.touched.push({ recordId, ref: ref.raw, ...res });
    }
  }
  await handleBranchKeys(ev, ctx, branch, project, out, projectKeys);
  // Основная ветка: коммиты задач «приехали» — по этой отметке выкладка
  // найдёт свои задачи (GitLab #165).
  const mainBranch = ctx.repo?.defaultBranch || ev.project?.default_branch;
  if (ctx.repo && ctx.eventId != null && mainBranch && branch === mainBranch) {
    const shas = [...(ev.commits ?? []).map((c) => c.id), ev.after ?? ''];
    await markLanded(ctx.repo.id, shas, ctx.eventId);
  }
  return out;
}
