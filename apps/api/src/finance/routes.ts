// Для всего раздела действует единая персональная проверка до чтения БД и 1С.

import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { pool } from '../db.js';
import { viewerOf } from '../auth/middleware.js';
import { log } from '../logger.js';
import { canSeeFinance } from './config.js';
import { bdrSourcesFromOnec } from './onec-sources.js';
import { bdrReport, localDay, localToday } from './bdr-report.js';
import { accountingBankReport } from './accounting-bank.js';
import { accountingReaderFor, getOnecConnectionStatus, ONEC_NOT_CONFIGURED_MESSAGE } from '../integrations/onec-documents.js';
import { accountingPayrollReport } from './accounting-payroll.js';
import { payrollXlsx } from './payroll-export.js';
import { periods, validPeriod } from './payroll-period.js';
import { classificationSchema, payrollLabels, setPayrollLabel } from './payroll-classification.js';
import { controlReviews, financeMonth, reviewSchema, saveReview } from './control-review.js';
import { findingExists, inspectMonth } from './control-service.js';
import { bdrArticles } from './bdr-fact.js';
import { bdrPlanCellSchema, saveBdrPlanCell } from './bdr-plan.js';
import { moneyPlanCellSchema, saveMoneyPlanCell } from './money-plan.js';
import { fillBdrPlanFromPrevious, fillMoneyPlanFromPrevious, moneyPlanItems, moneyPlanReport } from './money-plan-report.js';
import { planCommand, planControl, planQuery } from './plan-control.js';
import { planFillSchema } from './plan-fill.js';
import { moneyReport, periodOf } from './money-report.js';
import { moneyDetails } from './money-details.js';
import { MONEY_PARTY_CATALOGS } from '../integrations/onec.js';
import { financeOverview } from './overview-report.js';
import { calendarReport, debtsReport } from './settlements-report.js';
import { liquidityReport } from './liquidity-report.js';
import { intlLocale, t } from '@avateam/shared';

export const financeRouter: express.Router = express.Router();

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

function permissionsFor(req: Request) {
  const allowed = canSeeFinance(req.auth);
  const configured = [process.env.FINANCE_PLAN_APPROVE_LOGINS, process.env.FINANCE_PLAN_CONTROL_LOGINS]
    .every((setting) => setting?.split(',').some((value) => value.trim()));
  return { canEdit: allowed, canFill: allowed, planControl: allowed && configured };
}

// Эти списки регулируют только действия с уже доступным планом.
function listed(login: string, setting: string): boolean {
  const norm = login.trim().toLowerCase();
  if (!norm) return false;
  return setting.split(',').some(value => value.trim().toLowerCase() === norm);
}

/**
 * Есть ли в аккаунте второй активный согласующий (проходит canSeeFinance И
 * входит в FINANCE_PLAN_APPROVE_LOGINS), чтобы цикл согласования
 * (submit/approve/requestReopen) реально работал без блокировки периода.
 */
async function hasOtherPlanApprover(accountId: number, currentUserId: number): Promise<boolean> {
  const approveSetting = process.env.FINANCE_PLAN_APPROVE_LOGINS ?? '';
  if (!approveSetting.split(',').some((v) => v.trim())) return false;
  const { rows } = await pool.query<{
    id: number | string;
    role: string;
    login: string | null;
    is_staff: boolean | null;
  }>(
    `SELECT id, role, login, is_staff
       FROM users
      WHERE account_id = $1
        AND id <> $2
        AND status = 'active'
        AND type = 'user'`,
    [accountId, currentUserId],
  );
  return rows.some((u) => {
    const login = typeof u.login === 'string' ? u.login : '';
    return canSeeFinance({
      accountId,
      userId: Number(u.id),
      role: u.role,
      login,
      isStaff: u.is_staff !== false,
    }) && listed(login, approveSetting);
  });
}

async function planActor(req: Request) {
  const permissions = permissionsFor(req);
  if (!permissions.planControl || !req.auth?.userId) {
    throw Object.assign(new Error(t('Согласование планов не настроено.')), { status: 403 });
  }
  const hasOtherApprover = await hasOtherPlanApprover(req.auth.accountId, req.auth.userId);
  return {
    userId: req.auth.userId,
    edit: permissions.canEdit,
    approve: listed(req.auth.login, process.env.FINANCE_PLAN_APPROVE_LOGINS ?? ''),
    control: listed(req.auth.login, process.env.FINANCE_PLAN_CONTROL_LOGINS ?? ''),
    hasOtherApprover,
  };
}

const requirePlan = (action: 'canEdit' | 'canFill') => (req: Request, res: Response, next: NextFunction) => {
  if (!permissionsFor(req)[action]) {
    res.status(403).json({ error: t('Нет права на эту операцию с планом. Обратитесь к владельцу аккаунта.') });
    return;
  }
  next();
};

// Путь у гейта обязателен. Роутер смонтирован как app.use('/api', financeRouter),
// поэтому middleware без пути видит КАЖДЫЙ запрос к /api/* и обрывает 403 всё,
// что смонтировано ниже: календарь, привязки, ERP, /api/users, права типов,
// безопасность, админку. Владелец гейт проходит и ничего не замечает — на боевом
// это выглядело как «у администраторов пропал раздел Админ».
financeRouter.use('/finance', (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  if (!canSeeFinance(req.auth)) {
    res.status(403).json({ error: t('Доступ к разделу «Финансы» открыт только владельцу аккаунта. По вопросам доступа обратитесь к владельцу аккаунта.') });
    return;
  }
  next();
});

/*
 * `/finance/accounts` и `/finance/cashflow` убраны.
 *
 * Оба отдавали то, что и без них лежит внутри `/finance/overview`, и ни один
 * экран к ним не обращался. Лишняя ручка — это не бесплатно: её нужно держать в
 * голове при каждой правке прав и при каждом разборе доступа к финансам.
 */

financeRouter.get('/finance/plan-control', wrap(async (req, res) => {
  res.json(await planControl(planQuery.parse(req.query), await planActor(req)));
}));
financeRouter.post('/finance/plan-control', wrap(async (req, res) => {
  res.json(await planControl(planCommand.parse(req.body), await planActor(req)));
}));

// Источники собственного БДР в 1С: что опубликовано в OData УНФ и какие поля у
// регистров доходов, расходов и денег. Только имена объектов и полей, без сумм;
// закрыто той же проверкой доступа, что и весь раздел.
financeRouter.get('/finance/onec-sources', wrap(async (req, res) => {
  res.json(await bdrSourcesFromOnec(req.auth?.accountId ?? 0));
}));

// Собственный БДР (GitLab #208): факт — из 1С по запросу, план — ввод владельца.
// fresh=1 — «Обновить из 1С».
const bdrQuery = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  fresh: z.enum(['1']).optional(),
});
// «Обзор» на данных 1С: остатки, денежный поток за 12 месяцев, статьи, зарплата
// и налоги, прибыль из БДР. fresh=1 — «Обновить из 1С».
financeRouter.get('/finance/overview', wrap(async (req, res) => {
  const q = bdrQuery.parse(req.query);
  res.json(await financeOverview(req.auth?.accountId ?? 0, q.fresh === '1'));
}));

financeRouter.get('/finance/bdr', wrap(async (req, res) => {
  const q = bdrQuery.parse(req.query);
  res.json({ ...await bdrReport(req.auth?.accountId ?? 0, q.year ?? null, q.fresh === '1'), ...permissionsFor(req) });
}));

financeRouter.put('/finance/bdr/plan', requirePlan('canEdit'), wrap(async (req, res) => {
  const input = bdrPlanCellSchema.parse(req.body);
  res.json(await saveBdrPlanCell(input, req.auth?.userId ?? null));
}));

// «Заполнить по прошлому году»: факт прошлого года — в пустые ячейки плана.
financeRouter.post('/finance/bdr/plan/fill', requirePlan('canFill'), wrap(async (req, res) => {
  const { year, revisions } = planFillSchema.parse(req.body);
  res.json(await fillBdrPlanFromPrevious(req.auth?.accountId ?? 0, year, req.auth?.userId ?? null, revisions));
}));

// «План денег» (решение владельца 07.11.2026 — планировать в Team ERP): план по
// статьям ДДС рядом с фактом движения денег из 1С.
financeRouter.get('/finance/money-plan', wrap(async (req, res) => {
  const q = bdrQuery.parse(req.query);
  res.json({ ...await moneyPlanReport(req.auth?.accountId ?? 0, q.year ?? null, q.fresh === '1'), ...permissionsFor(req) });
}));
financeRouter.put('/finance/money-plan/cell', requirePlan('canEdit'), wrap(async (req, res) => {
  const input = moneyPlanCellSchema.parse(req.body);
  res.json(await saveMoneyPlanCell(input, req.auth?.userId ?? null));
}));
financeRouter.post('/finance/money-plan/fill', requirePlan('canFill'), wrap(async (req, res) => {
  const { year, revisions } = planFillSchema.parse(req.body);
  res.json(await fillMoneyPlanFromPrevious(req.auth?.accountId ?? 0, year, req.auth?.userId ?? null, revisions));
}));
financeRouter.get('/finance/money-plan/items', wrap(async (req, res) => {
  const accountId = req.auth?.accountId ?? 0;
  if (!getOnecConnectionStatus(accountId).configured) {
    return res.json({ configured: false, items: [], message: t('Подключение к 1С не настроено') });
  }
  res.json({ configured: true, items: await moneyPlanItems(accountId) });
}));

// Деньги из 1С: движение за период по статьям ДДС или по контрагентам, остатки
// по счетам и кассам; расшифровка строки до платежа. Тот же гейт «только
// владелец», fresh=1 — «Обновить из 1С».
const monthParam = financeMonth;
// Выписка существует только в контексте БП. Источник нельзя передать в запросе.
const bankQuery = z.object({ month: monthParam.optional() }).strict();
const bankLog = log('finance-accounting-bank');

function controlAccess(req: Request) {
  const allowed = canSeeFinance(req.auth);
  return { canReadPayroll: allowed, canReview: allowed };
}

financeRouter.get('/finance/access', (req, res) => {
  res.set('Cache-Control', 'private, no-store').json(controlAccess(req));
});

const payrollQuery = z.object({ month: monthParam.optional(), from: monthParam.optional() }).strict()
  .refine(q => !q.from || (!!q.month && validPeriod(q.from, q.month)), 'Выберите от 1 до 120 месяцев по порядку.');

async function loadPayroll(req: Request, res: Response, month: string, from?: string, today?: string) {
  let reader: ReturnType<typeof accountingReaderFor>;
  try { reader = accountingReaderFor(req.auth?.accountId ?? 0); }
  catch {
    res.status(503).json({ error: t('Подключение к Бухгалтерии не настроено. Обратитесь к администратору.') });
    return null;
  }
  const labels = await payrollLabels();
  try { return await accountingPayrollReport(reader, month, labels, from ?? month, today); }
  catch {
    bankLog.warn('Не удалось получить начисления из Бухгалтерии');
    res.status(502).json({ error: t('Не удалось проверить начисления за выбранный период. Обновите отчёт позже.') });
    return null;
  }
}

function unconfiguredPayrollReport(month: string, from = month) {
  const { prior } = periods(from, month);
  return {
    configured: false,
    message: t(ONEC_NOT_CONFIGURED_MESSAGE),
    source: 'accounting' as const,
    from,
    month,
    previousFrom: prior[0]!,
    previousMonth: prior[prior.length - 1]!,
    asOf: '',
    documents: { payroll: 0, bonus: 0 },
    trend: [],
    bankPaid: null,
    reconciliation: null,
    totals: {
      accrued: null, bonus: null, salary: null, allowances: null, compensation: null, other: null,
      incomeTax: null, withheld: null, net: null, paid: null, contributions: null, cost: null,
      previous: null, previousBonus: null, previousCost: null, delta: null, documentBonus: null,
    },
    rows: [],
    types: [],
    warnings: [t(ONEC_NOT_CONFIGURED_MESSAGE)],
    canClassify: false,
  };
}

financeRouter.get(['/finance/payroll', '/finance/payroll.xlsx'], wrap(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (!controlAccess(req).canReadPayroll) {
    return res.status(403).json({ error: t('Доступ к начислениям зарплаты выдаёт владелец аккаунта.') });
  }
  const q = payrollQuery.parse(req.query);
  const today = await localDay();
  // При первом открытии предлагаем предыдущий завершённый календарный месяц.
  let month = q.month;
  if (!month) {
    const first = new Date(today.slice(0, 7) + '-01T00:00:00Z');
    first.setUTCMonth(first.getUTCMonth() - 1);
    month = first.toISOString().slice(0, 7);
  }
  const isExport = req.path.endsWith('.xlsx');
  if (!isExport) {
    try { accountingReaderFor(req.auth?.accountId ?? 0); }
    catch {
      return res.json(unconfiguredPayrollReport(month, q.from ?? month));
    }
  }
  const report = await loadPayroll(req, res, month, q.from, today);
  if (!report) return;
  if (isExport) {
    const name = report.from === month ? month : report.from + '_' + month;
    res.set('Content-Disposition', 'attachment; filename="payroll-' + name + '.xlsx"');
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(payrollXlsx(report));
    return;
  }
  res.json({ configured: true, ...report, canClassify: canSeeFinance(req.auth) });
}));

financeRouter.put('/finance/payroll/classification', wrap(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const viewer = viewerOf(req);
  if (!canSeeFinance(req.auth)) {
    return res.status(403).json({ error: t('Доступ к разделу «Финансы» открыт только владельцу аккаунта. По вопросам доступа обратитесь к владельцу аккаунта.') });
  }
  const input = classificationSchema.parse(req.body);
  const report = await loadPayroll(req, res, input.month);
  if (!report) return;
  if (!report.types.some(item => item.kind === 'payroll' && item.code === input.code)) {
    return res.status(409).json({ error: t('Вид начисления не найден за этот месяц. Обновите отчёт.') });
  }
  return res.json(await setPayrollLabel(input, viewer.userId));
}));

financeRouter.get('/finance/control', wrap(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const q = bankQuery.parse(req.query);
  const today = await localDay();
  const month = q.month ?? today.slice(0, 7);
  const accountId = req.auth?.accountId ?? 0;
  try { accountingReaderFor(accountId); }
  catch {
    return res.json({
      configured: false,
      month,
      asOf: '',
      warnings: [t('Подключение к 1С:Бухгалтерии не настроено. Обратитесь к администратору.')],
      summary: { accounting: 0, unf: null, matched: null, accountingOnly: null, unfOnly: null },
      findings: [],
      recurring: [],
      reviews: {},
      canReview: controlAccess(req).canReview,
    });
  }
  let report;
  try { report = await inspectMonth(accountId, month, today); }
  catch {
    bankLog.warn({ month }, 'Не удалось получить данные для контроля');
    return res.status(502).json({ error: t('Не удалось получить полную выписку Бухгалтерии. Обновите список позже.') });
  }
  const reviews = await controlReviews(month, report.findings.map(item => item.id), viewerOf(req));
  return res.json({ configured: true, ...report, reviews, canReview: controlAccess(req).canReview });
}));

financeRouter.put('/finance/control/review', wrap(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (!controlAccess(req).canReview) {
    return res.status(403).json({ error: t('Для изменения проверки нужен доступ от владельца аккаунта.') });
  }
  const input = reviewSchema.parse(req.body);
  const today = await localDay();
  let exists;
  try { exists = await findingExists(req.auth?.accountId ?? 0, input.month, today, input.id); }
  catch { return res.status(502).json({ error: t('Не удалось сверить данные с 1С. Повторите сохранение позже.') }); }
  if (!exists) return res.status(409).json({ error: t('Результаты сверки изменились. Обновите список проверок.') });
  return res.json(await saveReview(input, viewerOf(req)));
}));

financeRouter.get('/finance/accounting-bank', wrap(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const { month } = bankQuery.parse(req.query);
  const period = month ?? (await localDay()).slice(0, 7);
  let reader: ReturnType<typeof accountingReaderFor>;
  try { reader = accountingReaderFor(req.auth?.accountId ?? 0); }
  catch {
    return res.json({
      configured: false,
      message: t(ONEC_NOT_CONFIGURED_MESSAGE),
      source: 'accounting' as const,
      month: period,
      asOf: '',
      totals: [],
      rows: [],
      partyNamesIncomplete: false,
    });
  }
  try { return res.json({ configured: true, ...await accountingBankReport(reader, period) }); }
  catch (e) {
    // В журнал попадает только причина из клиента 1С, без текста ответа и реквизитов.
    const reason = e instanceof Error && /^(?:1C |(?:Unexpected|Invalid|Incomplete|Inconsistent) 1C )/.test(e.message)
      ? e.message : 'Ошибка обработки выписки';
    bankLog.warn({ month: period, reason }, 'Выписка Бухгалтерии не получена');
    return res.status(502).json({ error: t('Не удалось получить полную выписку из 1С:Бухгалтерии. Обновите данные позже.') });
  }
}));

const moneyQuery = z.object({
  from: monthParam.optional(), to: monthParam.optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  by: z.enum(['item', 'party']).default('item'),
  /** cash — доходы и расходы по оплате (кассовый метод 1С), только по статьям. */
  source: z.enum(['money', 'cash']).default('money'),
  fresh: z.enum(['1']).optional(),
});
financeRouter.get('/finance/money', wrap(async (req, res) => {
  const q = moneyQuery.parse(req.query);
  res.json(await moneyReport(req.auth?.accountId ?? 0, q, q.fresh === '1'));
}));

const detailsQuery = z.object({
  from: monthParam, to: monthParam,
  section: z.enum(['income', 'outcome', 'transfer']),
  by: z.enum(['item', 'party']).default('item'),
  ref: z.guid().optional(),
  catalog: z.enum(MONEY_PARTY_CATALOGS).optional(),
  month: monthParam.optional(),
});
financeRouter.get('/finance/money/details', wrap(async (req, res) => {
  const q = detailsQuery.parse(req.query);
  const today = await localToday();
  res.json(await moneyDetails(req.auth?.accountId ?? 0, periodOf(q, today), today, {
    section: q.section, by: q.by, ref: q.ref?.toLowerCase() ?? null, catalog: q.catalog ?? null, month: q.month ?? null,
  }));
}));

// Долги из 1С: кто должен нам и кому должны мы, по контрагентам и давности.
// Платёжный календарь: неоплаченные счета по неделям вперёд и остаток на конец
// недели. Тот же гейт «только владелец», fresh=1 — «Обновить из 1С».
const freshQuery = z.object({ fresh: z.enum(['1']).optional() });
financeRouter.get('/finance/debts', wrap(async (req, res) => {
  const q = freshQuery.parse(req.query);
  res.json(await debtsReport(req.auth?.accountId ?? 0, q.fresh === '1'));
}));
// «Хватит ли денег»: деньги и расчёты не старше года против ближайших долгов,
// и что в 1С не закрыто. Тот же гейт «только владелец».
financeRouter.get('/finance/liquidity', wrap(async (req, res) => {
  const q = freshQuery.parse(req.query);
  res.json(await liquidityReport(req.auth?.accountId ?? 0, q.fresh === '1'));
}));
const calendarQuery = freshQuery.extend({ weeks: z.coerce.number().int().min(4).max(26).default(13) });
financeRouter.get('/finance/calendar', wrap(async (req, res) => {
  const q = calendarQuery.parse(req.query);
  res.json(await calendarReport(req.auth?.accountId ?? 0, q.weeks, q.fresh === '1'));
}));

// Статьи для «Добавить статью»: управленческий план счетов 1С.
financeRouter.get('/finance/bdr/articles', wrap(async (req, res) => {
  const accountId = req.auth?.accountId ?? 0;
  if (!getOnecConnectionStatus(accountId).configured) {
    return res.json({ configured: false, articles: [], message: t('Подключение к 1С не настроено') });
  }
  const q = freshQuery.parse(req.query);
  const map = await bdrArticles(accountId, { fresh: q.fresh === '1' });
  const articles = [...map.values()]
    .filter((a) => !a.deleted)
    .map(({ ref, code, title }) => ({ ref, code, title }))
    .sort((a, b) => a.code.localeCompare(b.code, intlLocale(), { numeric: true }));
  res.json({ configured: true, articles });
}));
