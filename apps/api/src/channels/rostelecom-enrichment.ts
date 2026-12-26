import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { primaryAccountId } from '../primary-account.js';
import { createRostelecomApiClient, identifyProviderAnswerer, type ProviderCallFacts, type ProviderDirectory,
  type RostelecomApiConfig } from './rostelecom-client.js';
import { isoOf, objectOf, textOf } from './communication-response.js';

interface ActionRow {
  id: number; accountId: number; type: string; channel: string; direction: string;
  authorId: number | null; externalId: string | null; payload: Record<string, unknown>;
}
interface EnrichmentDependencies {
  config(): RostelecomApiConfig | null;
  accountId(): Promise<number>;
  primaryAccountId(): Promise<number>;
  db: Db;
  transaction<T>(fn: (client: Db) => Promise<T>): Promise<T>;
  createClient(config: RostelecomApiConfig): Pick<ReturnType<typeof createRostelecomApiClient>, 'callInfo' | 'usersInfo'>;
  now(): Date;
}
interface CacheEntry<T> { expiresAt: number; value: Promise<T> }
interface CheckedFacts { facts: ProviderCallFacts | null; directory: ProviderDirectory | null; checkedAt: string; unavailable: boolean; errors?: string[] }

/**
 * Причина отказа АТС для разбора: какой метод и чем ответил. Пропускаются только
 * наши собственные формулировки и коды сети — произвольный текст провайдера в
 * данные звонка не попадает.
 */
const SAFE_REASON = /^(РТК: HTTP \d{3}|РТК вернул некорректный JSON|API РТК отклонил запрос( \(код -?\d{1,6}\))?|РТК не передал [а-яё ]{1,60}|Слишком большой ответ РТК|Ответ РТК оборван)$/i;
export function providerFailure(method: string, reason: unknown): string {
  const error = reason as { message?: unknown; name?: unknown; code?: unknown } | null;
  const message = typeof error?.message === 'string' ? error.message : '';
  if (SAFE_REASON.test(message)) return `${method}: ${message}`;
  const code = typeof error?.code === 'string' && /^[A-Z_]{3,40}$/.test(error.code) ? error.code
    : typeof error?.name === 'string' && /^[A-Za-z]{3,40}$/.test(error.name) ? error.name : 'ошибка';
  return `${method}: ${code}`;
}
const CALL_TTL = 60_000;
const DIRECTORY_TTL = 300_000;
const LOCK_NAMESPACE = 0x70686f6e;
/**
 * АТС готовит сведения о звонке не сразу: call_info через две секунды после
 * конца разговора отвечает «успешно», но без сведений (прод, 23.11.2026).
 * Поэтому неудачное уточнение повторяется фоном, пока не получится или не
 * кончатся попытки.
 */
const RETRY_MAX_ATTEMPTS = 6;
const RETRY_MIN_AGE_MS = 2 * 60_000;
const RETRY_WINDOW_MS = 24 * 3600_000;
const RETRY_BATCH = 5;
const SELECT_ACTION = `SELECT a.id,r.account_id AS "accountId",a.type,a.channel,a.direction,a.author_id AS "authorId",
  a.external_id AS "externalId",a.payload FROM record_actions a JOIN records r ON r.id=a.record_id
  WHERE r.account_id=$1 AND a.id=$2 AND r.deleted_at IS NULL AND NOT a.is_deleted AND NOT a.is_hidden`;

function configFromEnv(): RostelecomApiConfig | null {
  const clientId = process.env.ROSTELECOM_CLIENT_ID?.trim(); const signingKey = process.env.ROSTELECOM_SIGNING_KEY?.trim();
  const domain = process.env.ROSTELECOM_DOMAIN?.trim().toLowerCase();
  return clientId && signingKey && domain ? { clientId, signingKey, domain } : null;
}

function trustedSession(row: ActionRow | undefined, acc: number, domain: string): string | null {
  if (!row || Number(row.accountId) !== acc || row.type !== 'call' || row.channel !== 'phone' || row.authorId != null
    || !['in','out'].includes(row.direction)) return null;
  const call = objectOf(objectOf(row.payload).call); const session = textOf(call.sessionId);
  if (!session || session.length > 256 || row.externalId !== `rostelecom:${domain}:${session}`
    || (call.provider != null && call.provider !== 'rostelecom') || (call.domain != null && call.domain !== domain)) return null;
  return session;
}

/** Bound both resolved entries and in-flight requests; rejected reads can be retried. */
function cached<T>(map: Map<string, CacheEntry<T>>, key: string, now: number, ttl: number, limit: number, load: () => Promise<T>): Promise<T> {
  const found = map.get(key); if (found && found.expiresAt > now) return found.value;
  map.delete(key);
  for (const [oldKey, entry] of map) if (entry.expiresAt <= now) map.delete(oldKey);
  while (map.size >= limit) map.delete(map.keys().next().value!);
  const value = Promise.resolve().then(load);
  const entry = { expiresAt: now + ttl, value }; map.set(key, entry);
  void value.catch(() => { if (map.get(key) === entry) map.delete(key); });
  return value;
}

function routeNames(call: Record<string, unknown>, directory: ProviderDirectory | null): unknown[] {
  if (!Array.isArray(call.route)) return [];
  const label = (extension: unknown): string | null => {
    if (!directory || typeof extension !== 'string') return null;
    const matches = [...directory.users.filter((u) => u.extension === extension).map((u) => u.displayName || u.login),
      ...directory.groups.filter((g) => g.extension === extension).map((g) => g.name)];
    return matches.length === 1 ? textOf(matches[0]) : null;
  };
  return call.route.map((raw) => {
    const step = objectOf(raw);
    return { ...step, fromName: label(step.fromExtension) ?? textOf(step.fromName), targetName: label(step.targetExtension) ?? textOf(step.targetName) };
  });
}

/** Preserve the first positively identified operator and every concurrently received route leg. */
function mergeCall(previous: Record<string, unknown>, checked: CheckedFacts): Record<string, unknown> {
  const { facts, directory, checkedAt, unavailable } = checked;
  const result: Record<string, unknown> = { ...previous,
    enrichmentStatus: unavailable ? 'unavailable' : 'available',
    enrichmentMessage: unavailable ? 'Не удалось получить все сведения РТК. Повторите проверку позже.' : null,
    // Для разбора неполадок: какой запрос отклонён и с каким кодом. Пользователю не показывается.
    enrichmentError: unavailable && checked.errors?.length ? checked.errors.join('; ') : null,
    providerCheckedAt: checkedAt,
    // Счётчик попыток ограничивает фоновые повторы; удачная проверка его обнуляет.
    enrichmentAttempts: unavailable ? (Number(previous.enrichmentAttempts) || 0) + 1 : 0 };
  if (!facts) return result;
  Object.assign(result, facts);
  delete result.originatingNumber; delete result.directoryError;
  result.route = routeNames(previous, directory);
  result.historyComplete = previous.historyComplete === true;
  result.ivrSelection = previous.ivrSelectionAvailable === true ? previous.ivrSelection ?? null : null;
  result.ivrSelectionAvailable = previous.ivrSelectionAvailable === true;
  result.recordingAvailable = previous.recordingAvailable === true || facts.recordingAvailable;
  result.requestedNumber = textOf(previous.requestedNumber) ?? textOf(previous.requestNumber) ?? facts.requestedNumber;
  result.durationSeconds = facts.durationSeconds ?? previous.durationSeconds ?? null;
  result.startedAt = facts.startedAt ?? previous.startedAt ?? null;
  // An incomplete/late provider snapshot cannot revoke an observed connection.
  if (facts.outcome === 'unknown' && previous.outcome != null) {
    result.outcome = previous.outcome; result.outcomeSource = previous.outcomeSource ?? 'unknown';
  }
  if (previous.answerEvidence === 'operator' && previous.outcome === 'answered') {
    result.outcome = 'answered'; result.outcomeSource = previous.outcomeSource ?? 'events'; result.answerEvidence = 'operator';
    const first = objectOf(previous.answeredBy), latest = objectOf(facts.answeredBy);
    const same = (textOf(first.extension) && first.extension === latest.extension) || (textOf(first.sipUri) && first.sipUri === latest.sipUri);
    result.answeredBy = same ? { ...latest, ...first, sipUri: first.sipUri ?? latest.sipUri,
      displayName: first.displayName ?? latest.displayName, employeeId: first.employeeId ?? latest.employeeId,
      employeeName: first.employeeName ?? latest.employeeName } : previous.answeredBy;
  }
  return result;
}

export function createRostelecomEnricher(deps: EnrichmentDependencies) {
  const directories = new Map<string, CacheEntry<ProviderDirectory>>();
  const calls = new Map<string, CacheEntry<CheckedFacts>>();

  async function allowed(): Promise<{ acc: number; config: RostelecomApiConfig } | null> {
    const config = deps.config(); if (!config) return null;
    const acc = await deps.accountId();
    if (acc !== await deps.primaryAccountId()) return null;
    return { acc, config };
  }
  async function fetchFacts(acc: number, config: RostelecomApiConfig, sessionId: string): Promise<CheckedFacts> {
    const domainKey = `${acc}:${config.domain}`, key = `${domainKey}:${sessionId}`;
    return cached(calls, key, deps.now().getTime(), CALL_TTL, 256, async () => {
      const client = deps.createClient(config);
      const [info, directoryResult] = await Promise.allSettled([
        client.callInfo(sessionId), cached(directories, domainKey, deps.now().getTime(), DIRECTORY_TTL, 32, () => client.usersInfo()),
      ]);
      const directory = directoryResult.status === 'fulfilled' ? directoryResult.value : null;
      let facts = info.status === 'fulfilled' ? info.value : null;
      if (facts && directory) {
        facts = identifyProviderAnswerer(facts, directory, config.domain);
        if (facts.answerEvidence === 'operator' && facts.answeredBy) {
          const user = directory.users.filter((u) => u.extension === facts!.answeredBy!.extension);
          const email = user.length === 1 ? user[0]!.email?.trim().toLowerCase() : null;
          if (email) {
            const matches = (await deps.db.query<{ id: number; name: string | null; surname: string | null; login: string }>(
              `SELECT id,name,surname,login FROM users WHERE account_id=$1 AND kind='staff' AND lower(btrim(email))=$2`, [acc,email],
            )).rows;
            if (matches.length === 1) {
              const employee = matches[0]!;
              facts = { ...facts, answeredBy: { ...facts.answeredBy, employeeId: Number(employee.id),
                employeeName: [employee.name,employee.surname].filter(Boolean).join(' ') || employee.login } };
            }
          }
        }
      }
      const errors = [
        ...(info.status === 'rejected' ? [providerFailure('call_info', info.reason)] : []),
        ...(directoryResult.status === 'rejected' ? [providerFailure('users_info', directoryResult.reason)] : []),
      ];
      return { facts, directory, checkedAt: deps.now().toISOString(), unavailable: errors.length > 0, errors };
    });
  }

  async function refreshAction(actionId: number): Promise<boolean> {
    const context = await allowed(); if (!context) return false;
    const { acc, config } = context;
    const first = (await deps.db.query<ActionRow>(SELECT_ACTION, [acc,actionId])).rows[0];
    const sessionId = trustedSession(first, acc, config.domain); if (!sessionId) return false;
    const lastChecked = isoOf(objectOf(first!.payload.call).providerCheckedAt);
    if (lastChecked && deps.now().getTime() - Date.parse(lastChecked) >= 0 && deps.now().getTime() - Date.parse(lastChecked) < CALL_TTL) return false;
    let checked: CheckedFacts;
    try { checked = await fetchFacts(acc,config,sessionId); }
    catch { checked = { facts: null, directory: null, checkedAt: deps.now().toISOString(), unavailable: true }; }
    await deps.transaction(async (client) => {
      const key = `${acc}:rostelecom:${config.domain}:${sessionId}`;
      await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2))', [LOCK_NAMESPACE,key]);
      const current = (await client.query<ActionRow>(`${SELECT_ACTION} FOR UPDATE OF a`, [acc,actionId])).rows[0];
      if (trustedSession(current,acc,config.domain) !== sessionId) return;
      const call = mergeCall(objectOf(current!.payload.call),checked);
      await client.query(
        `UPDATE record_actions a SET payload=jsonb_set(COALESCE(a.payload,'{}'::jsonb),'{call}',$3::jsonb,true)
         FROM records r WHERE a.id=$2 AND a.record_id=r.id AND r.account_id=$1 AND NOT a.is_deleted
           AND r.deleted_at IS NULL AND a.type='call' AND a.channel='phone' AND a.author_id IS NULL`,
        [acc,actionId,JSON.stringify(call)],
      );
    });
    return true;
  }

  async function refreshSession(domain: string, sessionId: string): Promise<void> {
    const context = await allowed(); if (!context || domain !== context.config.domain) return;
    if (!sessionId || sessionId.length > 256) return;
    const rows = (await deps.db.query<{ id: number }>(
      `SELECT a.id FROM record_actions a JOIN records r ON r.id=a.record_id WHERE r.account_id=$1
       AND a.external_id=$2 AND a.type='call' AND a.channel='phone' AND a.author_id IS NULL
       AND NOT a.is_deleted AND NOT a.is_hidden AND r.deleted_at IS NULL ORDER BY a.id LIMIT 1`,
      [context.acc,`rostelecom:${domain}:${sessionId}`],
    )).rows;
    if (rows[0]) await refreshAction(Number(rows[0].id));
  }
  /** Фоновый прогон: повторить уточнение звонков, по которым АТС ещё не отдала сведения. */
  async function retryUnavailable(): Promise<number> {
    const context = await allowed(); if (!context) return 0;
    const now = deps.now().getTime();
    const rows = (await deps.db.query<{ id: number }>(
      `SELECT a.id FROM record_actions a JOIN records r ON r.id=a.record_id
       WHERE r.account_id=$1 AND a.type='call' AND a.channel='phone' AND a.author_id IS NULL
         AND NOT a.is_deleted AND NOT a.is_hidden AND r.deleted_at IS NULL AND a.external_id LIKE $2
         AND a.payload->'call'->>'enrichmentStatus'='unavailable' AND a.created_at > $3
         AND COALESCE((a.payload->'call'->>'enrichmentAttempts')::int,0) < $4
         AND COALESCE((a.payload->'call'->>'providerCheckedAt')::timestamptz,'epoch') < $5
       ORDER BY a.id DESC LIMIT $6`,
      [context.acc, `rostelecom:${context.config.domain.replace(/[\\%_]/g, '\\$&')}:%`, new Date(now - RETRY_WINDOW_MS).toISOString(),
        RETRY_MAX_ATTEMPTS, new Date(now - RETRY_MIN_AGE_MS).toISOString(), RETRY_BATCH],
    )).rows;
    let refreshed = 0;
    for (const row of rows) if (await refreshAction(Number(row.id))) refreshed += 1;
    return refreshed;
  }
  return { refreshAction, refreshSession, retryUnavailable };
}

const enricher = createRostelecomEnricher({ config: configFromEnv, accountId, primaryAccountId, db: pool,
  transaction: (fn) => tx(fn), createClient: createRostelecomApiClient, now: () => new Date() });
export const refreshRostelecomAction = enricher.refreshAction;
export const refreshRostelecomSession = enricher.refreshSession;
export const retryUnavailableRostelecomCalls = enricher.retryUnavailable;
