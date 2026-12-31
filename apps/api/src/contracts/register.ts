// Реестр типовых договоров: выдача номера и список.
//
// Номер выдаётся один раз и навсегда. Счётчик двигается одним оператором
// INSERT … ON CONFLICT … DO UPDATE … RETURNING: второй одновременный запрос
// ждёт на блокировке строки счётчика и получает следующее значение, а не то
// же самое. Строка журнала пишется той же транзакцией — номер не «сгорает» в
// счётчике без записи в реестре и не появляется в реестре без счётчика.
// Уникальные индексы contract_register (номер; вид + год + порядковый) —
// вторая линия: ошибись приложение, база повтор не примет.
//
// Счётчик стартует после максимального порядкового номера вида за год в самом
// журнале — так исторические № 01 и № 02 (миграция 0287) дают следующему 03.
// Карточка получает номер обычным updateRecord уже после фиксации: история,
// права и noDup — как при ручной правке. Упади запись в карточку — номер
// останется в реестре пропуском; пропуск допустим, повтор — нет.

import {
  CONTRACT_KINDS, HISTORICAL_STATUS, NO_CARD_STATUS, contractKindOf,
  type ContractKindDef, type ContractKindKey, type ContractRegisterPage, type ContractRegisterRow, type ContractRegisterStatus,
  type ContractTemplateRevision,
} from '@avateam/shared';
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { hasPermissionRole } from '../permission-context.js';
import { fieldRuleCache, type FieldRuleMap } from '../permissions.js';
import { updateRecord } from '../records.js';
import { recordReadScopeSql, withRecordActor, type Viewer } from '../records/scope.js';
import { counterYear, formatContractNumber } from '../document-workflows/templates/numbering.js';

function registerError(message: string, status: number, code?: string): never {
  throw Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
}

/** Серия счётчика вида в document_number_counters: с шаблонными сериями не пересекается (там нет двоеточия). */
const counterSeries = (kind: ContractKindKey): string => `contract:${kind}`;

interface DateParts { year: number; month: number }

function dateParts(docDate: string): DateParts {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(docDate);
  if (!m) registerError('Дата договора должна быть в виде ГГГГ-ММ-ДД', 400);
  return { year: Number(m[1]), month: Number(m[2]) };
}

/** Максимальный порядковый номер вида за год счётчика в журнале (0 — нет ни одного). */
const MAX_SEQ_SQL = `SELECT COALESCE(MAX(seq), 0) AS max FROM contract_register
  WHERE kind = $1 AND ($2::int = 0 OR year = $2::int)`;

/** Каким будет следующий номер вида на эту дату — без изменения счётчика. */
export async function previewContractNumber(kind: ContractKindKey, docDate: string): Promise<string> {
  const def = CONTRACT_KINDS[kind];
  const { year, month } = dateParts(docDate);
  const keyYear = counterYear(def.numberRule, year);
  const registered = Number((await pool.query(MAX_SEQ_SQL, [kind, keyYear])).rows[0].max);
  const counter = (await pool.query('SELECT last_value FROM document_number_counters WHERE series = $1 AND year = $2',
    [counterSeries(kind), keyYear])).rows[0];
  const seq = Math.max(registered, Number(counter?.last_value ?? 0)) + 1;
  return formatContractNumber(def.numberRule, { series: '', seq, year, month });
}

export interface RegisterInput {
  readonly kind: ContractKindKey;
  readonly recordId: number;
  /** Дата договора YYYY-MM-DD: из неё месяц и год номера. */
  readonly docDate: string;
  readonly partyTitle: string | null;
  readonly partyInn: string | null;
  readonly userId: number;
}

/**
 * Выдать номер карточке и записать его в реестр. Идемпотентно: у карточки с
 * номером в реестре возвращается он же — повторное «Сформировать» номер не меняет.
 */
export async function registerContract(input: RegisterInput): Promise<{ number: string; seq: number; created: boolean }> {
  const def = CONTRACT_KINDS[input.kind];
  const { year, month } = dateParts(input.docDate);
  const keyYear = counterYear(def.numberRule, year);
  const acc = await accountId();
  try {
    return await tx(async (c) => {
      // Одна карточка — одна регистрация: второй запрос по той же карточке ждёт первого.
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`contract-register:${input.recordId}`]);
      const existing = (await c.query('SELECT number, seq FROM contract_register WHERE record_id = $1', [input.recordId])).rows[0];
      if (existing) return { number: String(existing.number), seq: Number(existing.seq), created: false };
      const start = Number((await c.query(MAX_SEQ_SQL, [input.kind, keyYear])).rows[0].max);
      // Атомарный шаг счётчика. GREATEST догоняет журнал: исторические строки
      // вносят мимо счётчика, и без него номер совпал бы с уже занятым.
      const seq = Number((await c.query(`INSERT INTO document_number_counters (account_id, series, year, last_value)
          VALUES ($1, $2, $3, $4::int + 1)
        ON CONFLICT (account_id, series, year) DO UPDATE
          SET last_value = GREATEST(document_number_counters.last_value, $4::int) + 1
        RETURNING last_value`, [acc, counterSeries(input.kind), keyYear, start])).rows[0].last_value);
      const number = formatContractNumber(def.numberRule, { series: '', seq, year, month });
      await c.query(`INSERT INTO contract_register (account_id, kind, year, seq, number, doc_date, record_id, party_title, party_inn, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [acc, input.kind, year, seq, number, input.docDate, input.recordId, input.partyTitle, input.partyInn, input.userId]);
      return { number, seq, created: true };
    });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      registerError('Этот номер договора уже занят в реестре — повторите создание', 409, 'number_taken');
    }
    throw error;
  }
}

/** Что запомнить о формировании: версия шаблона и файлы. sha256 шаблона берётся из самой версии. */
export interface GenerationRecord {
  readonly recordId: number;
  readonly templateId: number;
  readonly templateVersionId: number;
  readonly edition: number;
  readonly documentSha256: string;
  readonly userId: number;
}

type Db = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

/**
 * Записать в реестр, по какой редакции шаблона сформирован договор. Зовётся в
 * той же транзакции, что и сохранение документа: редакция без записи в реестре
 * (и наоборот) не бывает. Каждое формирование — новая запись в template_history,
 * а колонки хранят последнее; повторное «Сформировать» по новой версии шаблона
 * поэтому видно и в реестре, и в истории.
 *
 * Возвращает снимок. null — у карточки нет строки реестра (номер вписан в
 * карточку руками, мимо реестра): записывать некуда, документ от этого не страдает.
 */
export async function recordGeneration(c: Db, input: GenerationRecord): Promise<ContractTemplateRevision | null> {
  const version = (await c.query('SELECT version, sha256 FROM document_template_versions WHERE id = $1', [input.templateVersionId])).rows[0];
  if (!version) return null;
  const entry = { edition: input.edition, templateId: input.templateId, versionId: input.templateVersionId,
    version: Number(version.version), sha256: String(version.sha256), documentSha256: input.documentSha256,
    at: new Date().toISOString(), by: input.userId };
  const row = (await c.query(`UPDATE contract_register
      SET template_id = $2, template_version_id = $3, template_version = $4, template_sha256 = $5, edition = $6,
          document_sha256 = $7, generated_at = $8::timestamptz, template_history = template_history || $9::jsonb
    WHERE record_id = $1 RETURNING generated_at AS "generatedAt"`,
  [input.recordId, input.templateId, input.templateVersionId, entry.version, entry.sha256, input.edition,
    input.documentSha256, entry.at, JSON.stringify([entry])])).rows[0];
  // Время — как его вернула база: ответ при создании и строка реестра потом совпадают до знака.
  return row ? revisionOf({ ...entry, at: row.generatedAt }) : null;
}

function revisionOf(e: Record<string, unknown>): ContractTemplateRevision {
  return {
    templateId: e.templateId == null ? null : Number(e.templateId), versionId: e.versionId == null ? null : Number(e.versionId),
    version: Number(e.version), sha256: String(e.sha256), edition: Number(e.edition),
    documentSha256: e.documentSha256 == null ? null : String(e.documentSha256), generatedAt: new Date(e.at as string | Date).toISOString(),
  };
}

/** Номер из реестра — в карточку. Пишет updateRecord: история, права на поле, noDup. */
export async function writeNumberToCard(recordId: number, number: string, userId: number): Promise<void> {
  const current = (await pool.query(`SELECT data->>'number' AS number FROM records WHERE id = $1`, [recordId])).rows[0]?.number;
  if (current === number) return;
  await updateRecord(recordId, { data: { number } }, userId);
}

/** Вид типового договора у карточки: по записи реестра, иначе null. */
export async function registeredKindOf(recordId: number): Promise<ContractKindDef | null> {
  const row = (await pool.query('SELECT kind FROM contract_register WHERE record_id = $1', [recordId])).rows[0];
  return contractKindOf(row?.kind);
}

export interface RegisterQuery {
  readonly kind?: ContractKindKey;
  /** Ключ статуса карточки или `historical`. */
  readonly status?: string;
  /** Поиск по номеру, контрагенту и ИНН. */
  readonly q?: string;
  readonly limit: number;
  readonly offset: number;
}

async function contractStatuses(seesOrphans: boolean): Promise<ContractRegisterStatus[]> {
  const rows = (await pool.query(`SELECT s.key, s.name FROM statuses s
      JOIN object_types ot ON ot.status_set_id = s.status_set_id
     WHERE ot.key = 'contract' AND NOT s.archived ORDER BY s.position, s.id`)).rows;
  return [...rows.map((r) => ({ key: String(r.key), name: String(r.name) })), HISTORICAL_STATUS, ...(seesOrphans ? [NO_CARD_STATUS] : [])];
}

const likePattern = (q: string): string => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

async function counterpartyTypeId(): Promise<number | null> {
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT id FROM object_types WHERE account_id = $1 AND key = 'counterparty'`,
    [acc],
  )).rows[0] as { id?: unknown } | undefined;
  return row?.id == null ? null : Number(row.id);
}

/**
 * Реестр глазами смотрящего. Строка с карточкой видна тому, кому видна
 * карточка (та же область, что у списка записей); историческая строка без
 * карточки — всем, кого маршрут пустил в реестр. Сделка — связанная через
 * родительскую или явную связь и тоже только видимая: чужую сделку по названию не раскрываем.
 *
 * Номер, чью карточку удалили (в корзину или совсем), из реестра не пропадает —
 * иначе пропуск в нумерации выглядел бы ошибкой. Но видят такую строку только
 * владелец и администратор без ограничивающей кастомной роли: проверить, была ли
 * карточка видна остальным, уже не по чему, а в строке остаются контрагент и ИНН.
 */
export async function listRegister(query: RegisterQuery, viewer: Viewer): Promise<ContractRegisterPage> {
  return withRecordActor(viewer.userId, async () => {
    const params: unknown[] = [];
    const scope = recordReadScopeSql(viewer, params);
    const partyScope = recordReadScopeSql(viewer, params);
    const partyReadable = `EXISTS (SELECT 1 FROM records r WHERE r.id = p.id AND r.deleted_at IS NULL ${partyScope})`;
    const hasLiveCounterparty = `EXISTS (SELECT 1 FROM records cp WHERE cp.id = r.counterparty_id AND cp.account_id = r.account_id AND cp.deleted_at IS NULL)`;
    const seesOrphans = viewer.role === 'owner' || (viewer.role === 'admin' && !hasPermissionRole());
    const rulesOf = fieldRuleCache(viewer.role);
    const partyTypeId = await counterpartyTypeId();
    const partyRules: FieldRuleMap = partyTypeId == null ? new Map() : await rulesOf(partyTypeId);
    const canViewInn = partyRules.get('inn')?.canView !== false;
    // Название, ID и ИНН контрагента показываются и участвуют в поиске только
    // если карточка контрагента доступна смотрящему (#557). Исторические строки
    // без карточки и удалённые карточки (только owner / admin без кастомной роли)
    // сохраняют снимок реестра. Поле ИНН дополнительно закрывается правилом поля counterparty.inn.
    const visiblePartyTitleSql = `CASE
      WHEN r.id IS NOT NULL AND r.deleted_at IS NULL THEN
        CASE
          WHEN p.id IS NOT NULL THEN p.title
          WHEN ${seesOrphans ? 'true' : 'false'} AND NOT ${hasLiveCounterparty} THEN g.party_title
          ELSE NULL
        END
      ELSE g.party_title
    END`;
    const visiblePartyInnSql = canViewInn
      ? `CASE
      WHEN r.id IS NOT NULL AND r.deleted_at IS NULL THEN
        CASE
          WHEN p.id IS NOT NULL THEN COALESCE(NULLIF(p.data->>'inn', ''), g.party_inn)
          WHEN ${seesOrphans ? 'true' : 'false'} AND NOT ${hasLiveCounterparty} THEN g.party_inn
          ELSE NULL
        END
      ELSE g.party_inn
    END`
      : 'NULL::text';
    const where: string[] = [`((g.historical AND r.id IS NULL)
      OR (r.id IS NOT NULL AND r.deleted_at IS NULL ${scope})
      OR (${seesOrphans ? 'true' : 'false'} AND NOT g.historical AND (r.id IS NULL OR r.deleted_at IS NOT NULL)))`];
    if (query.kind) where.push(`g.kind = $${params.push(query.kind)}`);
    if (query.status === HISTORICAL_STATUS.key) where.push('g.historical AND r.id IS NULL');
    else if (query.status === NO_CARD_STATUS.key) where.push('NOT g.historical AND (r.id IS NULL OR r.deleted_at IS NOT NULL)');
    else if (query.status) where.push(`r.deleted_at IS NULL AND s.key = $${params.push(query.status)}`);
    if (query.q?.trim()) {
      const p = `$${params.push(likePattern(query.q.trim()))}`;
      const searchPredicates = [
        `g.number ILIKE ${p}`,
        `COALESCE(${visiblePartyTitleSql}, '') ILIKE ${p}`,
        ...(canViewInn ? [`COALESCE(${visiblePartyInnSql}, '') ILIKE ${p}`] : []),
      ];
      where.push(`(${searchPredicates.join(' OR ')})`);
    }
    const from = `FROM contract_register g
      LEFT JOIN records r ON r.id = g.record_id
      LEFT JOIN statuses s ON s.id = r.status_id
      LEFT JOIN records p ON p.id = r.counterparty_id AND p.deleted_at IS NULL AND ${partyReadable}
      WHERE ${where.join(' AND ')}`;
    const total = Number((await pool.query(`SELECT count(*) AS n ${from}`, params)).rows[0].n);
    const rows = (await pool.query(`SELECT g.id, g.kind, g.number, to_char(g.doc_date, 'YYYY-MM-DD') AS "docDate", g.record_id AS "recordId",
        g.historical, g.created_at AS "createdAt",
        (r.id IS NOT NULL AND r.deleted_at IS NULL) AS "hasCard", r.title,
        p.id AS "partyId", (${visiblePartyTitleSql}) AS "visiblePartyTitle", (${visiblePartyInnSql}) AS "visiblePartyInn",
        s.key AS "statusKey", s.name AS "statusName", s.color AS "statusColor",
        g.template_id AS "templateId", g.template_version_id AS "templateVersionId", g.template_version AS "templateVersion",
        g.template_sha256 AS "templateSha256", g.edition, g.document_sha256 AS "documentSha256", g.generated_at AS "generatedAt",
        g.template_history AS "templateHistory",
        (SELECT doc.attachment_id FROM documents doc WHERE doc.record_id = g.record_id AND doc.edition IS NOT NULL
          ORDER BY doc.id DESC LIMIT 1) AS "attachmentId"
      ${from}
      ORDER BY g.doc_date DESC, g.id DESC LIMIT $${params.push(query.limit)} OFFSET $${params.push(query.offset)}`, params)).rows;
    const deals = await dealsOf(rows.filter((r) => r.hasCard).map((r) => r.recordId).filter((id) => id != null).map(Number), viewer);
    return { rows: rows.map((r) => toRow(r, deals.get(Number(r.recordId)) ?? [], canViewInn)), total, statuses: await contractStatuses(seesOrphans) };
  });
}

type RegisterDeal = NonNullable<ContractRegisterRow['deal']>;
/** Как у contractsOfDeals, учитываем родительскую сделку и обе стороны явных связей. */
async function dealsOf(contractIds: number[], viewer: Viewer): Promise<Map<number, RegisterDeal[]>> {
  const map = new Map<number, RegisterDeal[]>();
  if (!contractIds.length) return map;
  const params: unknown[] = [contractIds];
  const scope = recordReadScopeSql(viewer, params);
  const rows = (await pool.query(`WITH pairs AS (
      SELECT c.id AS contract_id, c.parent_id AS deal_id FROM records c WHERE c.id=ANY($1::bigint[]) AND c.deleted_at IS NULL
      UNION SELECT l.from_id, l.to_id FROM record_links l WHERE l.from_id = ANY($1::bigint[])
      UNION SELECT l.to_id, l.from_id FROM record_links l WHERE l.to_id = ANY($1::bigint[]))
    SELECT x.contract_id, r.id, r.title FROM pairs x
      JOIN records r ON r.id = x.deal_id JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'deal'
     WHERE r.deleted_at IS NULL ${scope} ORDER BY r.id`, params)).rows;
  for (const row of rows) {
    const id = Number(row.contract_id);
    const deals = map.get(id) ?? [];
    deals.push({ id: Number(row.id), title: String(row.title) });
    map.set(id, deals);
  }
  return map;
}

function toRow(r: Record<string, unknown>, deals: RegisterDeal[], canViewInn: boolean): ContractRegisterRow {
  const kind = String(r.kind) as ContractKindKey;
  const withCard = Boolean(r.hasCard);
  // Без карточки: исторический договор — «подписан, из архива», иначе карточку удалили.
  const orphan = r.historical ? HISTORICAL_STATUS : NO_CARD_STATUS;
  return {
    id: Number(r.id), kind, kindLabel: contractKindOf(kind)?.label ?? kind, number: String(r.number), docDate: String(r.docDate),
    recordId: withCard ? Number(r.recordId) : null, title: withCard ? (r.title as string | null) ?? null : null,
    party: { id: withCard && r.partyId != null ? Number(r.partyId) : null,
      title: (r.visiblePartyTitle as string | null) ?? null,
      inn: canViewInn ? ((r.visiblePartyInn as string | null) ?? null) : null },
    deal: deals[0] ?? null, deals,
    statusKey: withCard ? String(r.statusKey ?? '') : orphan.key,
    statusName: withCard ? String(r.statusName ?? 'Без статуса') : orphan.name,
    statusColor: withCard ? (r.statusColor as string | null) ?? null : null,
    historical: Boolean(r.historical), attachmentId: withCard && r.attachmentId != null ? Number(r.attachmentId) : null,
    // Редакция шаблона — свойство строки реестра, а не карточки: видна и когда карточку удалили.
    template: r.templateVersion == null ? null : revisionOf({ templateId: r.templateId, versionId: r.templateVersionId,
      version: r.templateVersion, sha256: r.templateSha256, edition: r.edition, documentSha256: r.documentSha256, at: r.generatedAt }),
    templateHistory: Array.isArray(r.templateHistory) ? (r.templateHistory as Record<string, unknown>[]).map(revisionOf) : [],
    createdAt: new Date(String(r.createdAt)).toISOString(),
  };
}
