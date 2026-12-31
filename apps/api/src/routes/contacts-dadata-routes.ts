import type { Request, Response } from 'express';
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import { getRecord, isRecordAuditor, recordVisibleTo, updateRecord } from '../records.js';
import { can } from '../permissions.js';
import { dadataApplyFieldsSchema } from '../security/bounded-array.js';
import { makeLimiter } from '../security/rate-limit.js';
import { getContactHistory, getContactDealsSum, contactGraph } from '../contacts.js';
import { contactMailMessage, contactMailAttachment } from '../crm/team-mail.js';
import { readStored } from '../files/storage.js';
import { searchRecords, searchPaginationSchema } from '../search.js';
import { searchWikiPages } from '../dev/wiki-search.js';
import { searchMeetings } from '../calendar/model.js';
import {
  dadataConfigured, suggestParty, findPartyByInn, suggestAddress, suggestBank, findPartyRaw,
} from '../integrations/dadata.js';
import { mergePartyFields, partyFields, validInn, uniquePartyByIds } from '../integrations/party-data.js';
import { verificationPatch, verifyParty } from '../integrations/party-verify.js';
import { createApiRouter, taskViewQuerySchema, wrap } from './shared.js';
import { t } from '@avateam/shared';

export const contactsDadataRouter = createApiRouter();

/*
 * Данные контакта отдаются только тем, кому видна сама запись.
 *
 * Эти три маршрута спрашивали контакт по номеру и не проверяли видимость: любой
 * сотрудник аккаунта мог перебором вытащить переписку и суммы сделок по чужим
 * контрагентам, включая команды, к которым доступа не имеет.
 */
async function contactOrNull(req: Request, res: Response): Promise<number | null> {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0 || !(await recordVisibleTo(id, viewerOf(req)))) {
    res.status(404).json({ error: t('Контакт не найден') });
    return null;
  }
  return id;
}

// История контакта (контрагента): единая лента записей + действий.
contactsDadataRouter.get('/contacts/:id/history', wrap(async (req, res) => {
  const id = await contactOrNull(req, res);
  if (id == null) return;
  res.json(await getContactHistory(id, viewerOf(req)));
}));

// Письмо из ленты контрагента: своё или из рабочего ящика коллеги (GitLab #293).
// Только чтение: отметка «прочитано» у владельца ящика не меняется.
const feedIdSchema = z.coerce.number().int().positive().safe();
contactsDadataRouter.get('/contacts/:id/mail/:messageId', wrap(async (req, res) => {
  const id = await contactOrNull(req, res);
  if (id == null) return;
  const messageId = feedIdSchema.safeParse(req.params.messageId);
  const message = messageId.success ? await contactMailMessage(id, viewerOf(req), messageId.data) : null;
  if (!message) return res.status(404).json({ error: t('Письмо не найдено') });
  res.json(message);
}));

contactsDadataRouter.get('/contacts/:id/mail/:messageId/attachments/:attachmentId/download', wrap(async (req, res) => {
  const id = await contactOrNull(req, res);
  if (id == null) return;
  const messageId = feedIdSchema.safeParse(req.params.messageId);
  const attachmentId = feedIdSchema.safeParse(req.params.attachmentId);
  const att = messageId.success && attachmentId.success
    ? await contactMailAttachment(id, viewerOf(req), messageId.data, attachmentId.data) : null;
  if (!att) return res.status(404).json({ error: t('Вложение не найдено') });
  let buf: Buffer;
  try {
    buf = await readStored(att.storageKey);
  } catch {
    return res.status(410).json({ error: t('Содержимое вложения недоступно') });
  }
  // Чужой файл никогда не открываем в окне приложения: только скачивание.
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(att.filename)}`);
  res.send(buf);
}));

// Сделки контакта: число и сумма data.amount.
contactsDadataRouter.get('/contacts/:id/deals-sum', wrap(async (req, res) => {
  const id = await contactOrNull(req, res);
  if (id == null) return;
  res.json(await getContactDealsSum(id, viewerOf(req)));
}));

// Company-граф: структура контрагента (узлы + рёбра: родитель/дочерние/сделки/связи).
contactsDadataRouter.get('/contacts/:id/graph', wrap(async (req, res) => {
  const id = await contactOrNull(req, res);
  if (id == null) return;
  res.json(await contactGraph(id, viewerOf(req)));
}));

// Подсказки DaData (организации, адреса, банки). Ключ живёт в окружении API,
// браузер ходит сюда — иначе платный ключ утёк бы в клиентский код.
// Запрос короче двух знаков не шлём: DaData на них отвечает мусором, а счётчик
// запросов тратится.
const MIN_SUGGEST_QUERY = 2;

contactsDadataRouter.get('/dadata/status', wrap(async (_req, res) => {
  res.json({ configured: dadataConfigured() });
}));

contactsDadataRouter.get('/dadata/party', wrap(async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  if (q.length < MIN_SUGGEST_QUERY) { res.json([]); return; }
  // Строка из одних цифр длиной в ИНН — это ИНН: ищем точно, а не «похожие».
  const byInn = /^\d{10}$|^\d{12}$/.test(q);
  res.json(byInn ? await findPartyByInn(q) : await suggestParty(q));
}));

// Fetch by the selected identifier, retaining all data supplied by the provider.
contactsDadataRouter.post('/records/:id/dadata', wrap(async (req, res) => {
  const { inn, kpp, ogrn } = z.object({ inn: z.string().refine(validInn, 'Некорректный ИНН'), kpp: z.string().regex(/^\d{9}$/).optional(), ogrn: z.string().regex(/^(\d{13}|\d{15})$/).optional() }).parse(req.body);
  const id = Number(req.params.id);
  const viewer = viewerOf(req);
  const record = await getRecord(id, viewer);
  if (!record) return res.status(404).json({ error: t('Контрагент не найден') });
  if (record.objectTypeKey !== 'counterparty') return res.status(400).json({ error: t('Реквизиты организации заполняются в карточке контрагента. Сотрудника привяжите к нему через поле «Контрагент».') });
  if (!(await can('counterparty', req.auth!.role, 'edit')) || await isRecordAuditor(id, req.auth!.userId)) return res.status(403).json({ error: t('Редактирование запрещено') });
  if (record.data.inn && record.data.inn !== inn) return res.status(409).json({ error: t('В карточке указан другой ИНН. Сначала проверьте реквизиты.') });
  if (record.data.kpp && kpp && record.data.kpp !== kpp) return res.status(409).json({ error: t('В карточке указан другой КПП. Сначала проверьте подразделение.') });
  if (record.data.ogrn && ogrn && record.data.ogrn !== ogrn) return res.status(409).json({ error: t('В карточке указан другой ОГРН. Сначала проверьте организацию.') });
  const found = uniquePartyByIds(await findPartyRaw(inn, kpp || record.data.kpp || undefined), inn, kpp || record.data.kpp || undefined, ogrn || record.data.ogrn || undefined);
  if (!found) return res.status(409).json({ error: t('Не найдено единственное совпадение. Уточните ИНН, КПП и ОГРН.') });
  await updateRecord(id, { data: mergePartyFields(record.data, partyFields(found)) }, req.auth!.userId);
  res.json(await getRecord(id, viewer));
}));

// Сверка заполненной карточки с реестром: статус, руководитель, даты и расхождения.
// Пустые поля заполняются сразу; расхождения меняются, только если их перечислили в apply.
contactsDadataRouter.post('/records/:id/dadata/verify', wrap(async (req, res) => {
  const { apply } = z.object({ apply: dadataApplyFieldsSchema }).parse(req.body ?? {});
  const id = Number(req.params.id);
  const viewer = viewerOf(req);
  const record = await getRecord(id, viewer);
  if (!record) return res.status(404).json({ error: t('Контрагент не найден') });
  if (record.objectTypeKey !== 'counterparty') return res.status(400).json({ error: t('Сверка доступна только для контрагента') });
  if (!(await can('counterparty', req.auth!.role, 'edit')) || await isRecordAuditor(id, req.auth!.userId)) return res.status(403).json({ error: t('Редактирование запрещено') });
  const inn = typeof record.data.inn === 'string' ? record.data.inn.trim() : '';
  if (!validInn(inn)) return res.status(400).json({ error: t('В карточке нет корректного ИНН. Найдите организацию по названию.') });
  const kpp = typeof record.data.kpp === 'string' && record.data.kpp ? record.data.kpp : undefined;
  const ogrn = typeof record.data.ogrn === 'string' && record.data.ogrn ? record.data.ogrn : undefined;
  const found = uniquePartyByIds(await findPartyRaw(inn, kpp), inn, kpp, ogrn);
  if (!found) return res.status(409).json({ error: t('В реестре нет единственной организации с этими ИНН, КПП и ОГРН. Проверьте реквизиты.') });
  const verification = verifyParty(record.data, found);
  await updateRecord(id, { data: verificationPatch(found, verification, apply) }, req.auth!.userId);
  const fresh = await getRecord(id, viewer);
  res.json({ record: fresh, verification: apply.length ? verifyParty(fresh?.data ?? {}, found, verification.checkedAt) : verification });
}));

contactsDadataRouter.get('/dadata/address', wrap(async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  if (q.length < MIN_SUGGEST_QUERY) { res.json([]); return; }
  res.json(await suggestAddress(q));
}));

contactsDadataRouter.get('/dadata/bank', wrap(async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  if (q.length < MIN_SUGGEST_QUERY) { res.json([]); return; }
  res.json(await suggestBank(q));
}));

const MAX_SEARCH_QUERY_LEN = 200;
const searchLimiter = makeLimiter(60_000, 120);

// Сквозной поиск: записи (tsvector+GIN, ts_rank) и статьи вики за один запрос,
// обе выдачи — с учётом RBAC-видимости. Записи и вики ищутся вместе: человек не
// делит на «где-то в задачах» и «где-то в регламентах» — он просто помнит слово.
// ?page=/&limit= — пагинация ЗАПИСЕЙ (по умолчанию 1/30, максимум 100 на
// страницу), как у /api/records/search: CommandPalette догружает страницы при
// >30 совпадениях. Вики отдаётся целиком — её выдача короткая.
contactsDadataRouter.get('/search', searchLimiter, wrap(async (req, res) => {
  const q = req.query.q ? String(req.query.q).trim().slice(0, MAX_SEARCH_QUERY_LEN) : '';
  const viewer = viewerOf(req);
  const { page, limit } = searchPaginationSchema.parse(req.query);
  // Встречи календаря — первой страницей, как вики: выдача короткая (жучок №151).
  const [records, wiki, events] = await Promise.all([
    searchRecords(q, viewer, { page, limit, ...taskViewQuerySchema.parse(req.query) }),
    searchWikiPages(q, viewer, 'all'),
    page === 1 ? searchMeetings(q, viewer) : Promise.resolve([]),
  ]);
  res.json({ records, wiki, events });
}));
