import { intlLocale, zonedParts, zonedTimeToInstant, zonedWeekday } from '@avateam/shared';
import { requestLocale } from '../client-locale.js';

export interface ActionContext { now: Date; timeZone: string; userId: number; userName?: string }
export const ACTION_VERSION = 1;

export function actionContextPrompt(ctx: ActionContext): string {
  if (requestLocale() === 'en') {
    const date = new Intl.DateTimeFormat('en-US', { timeZone: ctx.timeZone, dateStyle: 'full', timeStyle: 'short' }).format(ctx.now);
    return `Current time: ${date}, timezone ${ctx.timeZone}. Current user: ${ctx.userName ?? ''}, id=${ctx.userId}. ` +
      `"Assign to me" means assigneeIds=[${ctx.userId}]. Calculate relative dates from today; do not invent a year. ` +
      `Dates and deadlines in tool responses are already in timezone ${ctx.timeZone} — report them as returned without shifting. ` +
      'If a due time is not specified, use 23:59 in the given timezone and show the exact date. Do not invent arbitrary projects, teams, or assignees.';
  }
  const date = new Intl.DateTimeFormat('ru-RU', { timeZone: ctx.timeZone, dateStyle: 'full', timeStyle: 'short' }).format(ctx.now);
  return `Сейчас ${date}, часовой пояс ${ctx.timeZone}. Текущий пользователь: ${ctx.userName ?? ''}, id=${ctx.userId}. ` +
    `«На меня» означает assigneeIds=[${ctx.userId}]. Относительные сроки считай от текущей даты; не выдумывай год. ` +
    `Даты и сроки в ответах инструментов уже указаны в поясе ${ctx.timeZone} — называй их как есть, не сдвигая. ` +
    'Если время срока не указано, используй 23:59 в указанном часовом поясе и покажи точную дату. Не подставляй произвольные проекты, команды или исполнителей.';
}

/** Resolve only explicit, unambiguous shortcuts in this request, before confirmation. */
/** #619: «на меня» назначает текущего пользователя только в однозначном запросе на одну задачу. */
function assignsToMe(args: Record<string, unknown>, prompt: string, text: string, multiple: boolean): boolean {
  const phrase = /(?<![\p{L}\p{N}])на меня(?![\p{L}\p{N}])/gu;
  const matches = [...text.matchAll(phrase)];
  if (multiple || matches.length !== 1) return false;
  if (/не\s+на меня|на меня\s+и\s/u.test(text)) return false;

  // Несколько задач или другой исполнитель — оставляем распределение модели.
  if (/(?<![\p{L}])(?:перв\p{L}*|втор\p{L}*|треть\p{L}*|четв[её]рт\p{L}*|две\s+задачи|три\s+задачи|несколько\s+задач|задачи)(?![\p{L}])/u.test(text)) return false;
  const original = prompt.replace(/«[^»]*»|"[^"]*"/g, '');
  if (/(?:^|[\s,])(?:на|для)\s+(?!(?:Меня|Мне|Завтра|Сегодня|Понедельник|Вторник|Среду|Четверг|Пятницу|Субботу|Воскресенье)(?![\p{L}]))[А-ЯЁ][а-яё]+/u.test(original)) return false;
  if (/(?:на|для)\s+(?:коллег\p{L}*|сотрудник\p{L}*|исполнител\p{L}*)/u.test(text)) return false;

  // Фраза входит в название или описание задачи, а не задаёт исполнителя.
  const data = args.data && typeof args.data === 'object' && !Array.isArray(args.data)
    ? args.data as Record<string, unknown> : {};
  const contents = [args.title, data.description, data.steps, data.actual, data.expected];
  for (const value of contents) {
    if (typeof value !== 'string') continue;
    const part = value.toLowerCase().trim();
    if (part && /на меня/u.test(part) && text.includes(part)) {
      const rest = text.split(part).join(' ');
      if (!/на меня/u.test(rest)) return false;
    }
  }

  const index = matches[0]!.index ?? 0;
  const clause = text.slice(0, index).split(/[,.!?;:\n]/u).pop() ?? '';
  if (/(?:жалоб\p{L}*|претензи\p{L}*|донос\p{L}*|отзыв\p{L}*|заявлени\p{L}*|апелляци\p{L}*|иск|нападени\p{L}*|давлени\p{L}*|влияни\p{L}*|обид\p{L}*|злит\p{L}*|злость|наде[ей]\p{L}*|рассчитыва\p{L}*|ссыл\p{L}*)(?:\s+[\p{L}\p{N}-]+){0,3}\s*$/u.test(clause)) {
    return false;
  }
  return true;
}

export function applyTaskShortcuts(
  args: Record<string, unknown>,
  prompt: string,
  ctx: ActionContext,
  opts: { multiple?: boolean; multipleTasks?: boolean } = {},
): Record<string, unknown> {
  const out = { ...args };
  if (args.objectTypeKey !== 'task') return out;
  const isMultiple = opts.multiple === true || opts.multipleTasks === true;
  if (isMultiple) return out;
  const text = prompt.toLowerCase().replace(/«[^»]*»|"[^"]*"/g, '');
  if (assignsToMe(args, prompt, text, isMultiple)) out.assigneeIds = [ctx.userId];
  // More complex date expressions (specific time, next week, explicit date) are
  // left to the model and remain visible in the confirmation preview.
  const match = /(?:со сроком|срок|дедлайн)\s+(?:в|во)\s+(понедельник|вторник|среду|четверг|пятницу|субботу|воскресенье)\s*[.!]?$/u.exec(text.trim());
  if (match) {
    const weekday = ['воскресенье', 'понедельник', 'вторник', 'среду', 'четверг', 'пятницу', 'субботу'].indexOf(match[1]!);
    const p = zonedParts(ctx.now, ctx.timeZone);
    const offset = (weekday - zonedWeekday(ctx.now, ctx.timeZone) + 7) % 7;
    const day = new Date(Date.UTC(p.year, p.month - 1, p.day + offset));
    out.dueAt = zonedTimeToInstant(ctx.timeZone, day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), 23, 59).toISOString();
  }
  return out;
}

export function taskActionDetails(args: Record<string, unknown>, ctx: ActionContext, names: ReadonlyMap<number, string>): string {
  const isEn = requestLocale() === 'en';
  const ids = Array.isArray(args.assigneeIds) ? args.assigneeIds as number[] : [];
  const people = ids.map(id => names.get(id) ?? (id === ctx.userId ? (isEn ? 'You' : 'Вы') : `#${id}`)).join(', ') || (isEn ? 'not specified' : 'не указан');
  const due = typeof args.dueAt === 'string' ? new Date(args.dueAt) : null;
  const date = due && Number.isFinite(due.getTime())
    ? new Intl.DateTimeFormat(intlLocale(), { timeZone: ctx.timeZone, dateStyle: 'long', timeStyle: 'short' }).format(due)
    : (isEn ? 'not specified' : 'не указан');
  return isEn
    ? `Assignee: ${people}. Due: ${date} (${ctx.timeZone}).`
    : `Исполнитель: ${people}. Срок: ${date} (${ctx.timeZone}).`;
}
