// MCP: журнал входов и посещений сотрудников (только администратору, только чтение).
//
// Раньше журнал был виден только в интерфейсе (Администрирование → сотрудник →
// «Активность»), а агенту-аудитору оставались list_users без даты входа и лента
// записей. Права — те же, что у карточки: assertActivityAdmin (owner/admin), а
// роль ключа урезается политикой (roleLimit), так что ключ участника получит 403
// даже у администратора. Ключу инструмент выдаётся только явно — см. key-policy.ts.
import {
  listActivityJournal, decodeJournalCursor, JOURNAL_KINDS, type JournalKind,
  DEFAULT_JOURNAL_LIMIT, MAX_JOURNAL_LIMIT, MAX_JOURNAL_DAYS, SESSION_GAP_MINUTES,
} from '../user-activity-journal.js';
import { assertActivityAdmin } from '../user-activity.js';
import {
  asObject, optionalId, optionalIsoDate, optionalLimit, optionalBoolean, optionalString,
  InvalidToolArgs, type McpTool,
} from './args.js';
import { t } from '@avateam/shared';

const DEFAULT_DAYS = 7;

function optionalKinds(obj: Record<string, unknown>): JournalKind[] {
  const raw = obj.types;
  if (raw === undefined || raw === null) return [...JOURNAL_KINDS];
  if (!Array.isArray(raw) || raw.length === 0
    || raw.some((v) => typeof v !== 'string' || !(JOURNAL_KINDS as readonly string[]).includes(v))) {
    throw new InvalidToolArgs(t('Поле "types" — непустой массив из: {v0}', { v0: JOURNAL_KINDS.join(', ') }));
  }
  return [...new Set(raw as JournalKind[])];
}

export const activityTools: McpTool[] = [
  {
    name: 'list_user_activity',
    description:
      'Журнал входов и посещений сотрудников за период [from, to) — только администратору, только чтение. '
      + 'События по возрастанию времени: login — входы, выходы, неудачные входы, блокировки, сброс сессий (ip, user-agent); '
      + 'session — открытые сейчас сессии браузера, начатые в периоде (создана, последняя активность, ip, user-agent; '
      + 'завершённые сессии в базе не хранятся — их видно по событиям login); '
      + 'view — переходы в интерфейсе: record_view с recordId, названием и типом записи или page_view с ключом раздела '
      + `(повторный заход на ту же страницу пишется после перерыва больше ${SESSION_GAP_MINUTES} минут); `
      + 'action — действия над данными (тип события и запись, без содержимого). '
      + 'Работа только по MCP-ключу в журнал не попадает, кроме action. '
      + 'summary=true добавляет сводку по сотруднику и дню в поясе организации: первый и последний заход, входы, '
      + `серии работы (перерыв больше ${SESSION_GAP_MINUTES} минут — новая серия), просмотры, разные записи, действия. `
      + 'Длинный период листается курсором: nextCursor передаётся в cursor следующего вызова. '
      + 'viewsJournalSince — с какого момента ведётся журнал просмотров.',
    inputSchema: {
      type: 'object',
      properties: {
        userId: { type: 'integer', minimum: 1, description: 'id сотрудника из list_users; без него — все сотрудники' },
        from: { type: 'string', description: `Начало периода включительно, ISO-8601 (по умолчанию — ${DEFAULT_DAYS} дней до to)` },
        to: { type: 'string', description: 'Конец периода не включительно, ISO-8601 (по умолчанию — сейчас)' },
        types: {
          type: 'array', items: { type: 'string', enum: [...JOURNAL_KINDS] },
          description: 'Какие события вернуть в items: login, session, view, action (по умолчанию все)',
        },
        summary: { type: 'boolean', description: 'Добавить сводку по дням (по умолчанию false)' },
        limit: {
          type: 'integer', minimum: 1, maximum: MAX_JOURNAL_LIMIT,
          description: `Событий на страницу (по умолчанию ${DEFAULT_JOURNAL_LIMIT})`,
        },
        cursor: { type: 'string', description: 'nextCursor из предыдущего ответа — продолжить с места остановки' },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args ?? {});
      const userId = optionalId(obj, 'userId');
      const toIso = optionalIsoDate(obj, 'to');
      const fromIso = optionalIsoDate(obj, 'from');
      const to = toIso ? new Date(toIso) : new Date();
      const from = fromIso ? new Date(fromIso) : new Date(to.getTime() - DEFAULT_DAYS * 86_400_000);
      if (!(from < to)) throw new InvalidToolArgs('Поле "from" должно быть раньше "to"');
      if (to.getTime() - from.getTime() > MAX_JOURNAL_DAYS * 86_400_000) {
        throw new InvalidToolArgs(t('Период — не больше {v0} дней', { v0: MAX_JOURNAL_DAYS }));
      }
      const kinds = optionalKinds(obj);
      const summary = optionalBoolean(obj, 'summary') ?? false;
      const limit = optionalLimit(obj, 'limit', DEFAULT_JOURNAL_LIMIT, MAX_JOURNAL_LIMIT);
      const rawCursor = optionalString(obj, 'cursor');
      const cursor = rawCursor ? decodeJournalCursor(rawCursor) : undefined;
      if (cursor === null) throw new InvalidToolArgs('Поле "cursor" — значение nextCursor из прошлого ответа');
      // Права — до обращения к базе: ключ участника не узнаёт даже, есть ли такой сотрудник.
      assertActivityAdmin(viewer);
      return listActivityJournal(viewer, { userId, from, to, kinds, limit, cursor, summary });
    },
  },
];
