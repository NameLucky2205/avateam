/**
 * Шаблоны ответов клиенту: готовые фразы службы поддержки.
 *
 * Аудит 12.10.2026: шаблонов не было ни в интерфейсе, ни в API — каждый
 * оператор набирал «Здравствуйте, обращение принято» руками. Подстановки —
 * по-русски, чтобы администратор писал шаблон без справочника.
 */
export interface ReplyTemplate { id: string; title: string; text: string }
export interface ReplyContext { clientName: string | null; ticketNumber: number | null; operatorName: string | null }

export const MAX_REPLY_TEMPLATES = 50;
const MAX_TITLE = 80;
const MAX_TEXT = 4000;

/** {{клиент}}/{{client}}, {{номер}}/{{number}}, {{оператор}}/{{operator}}; неизвестное и пустое — пусто, а не скобки у клиента. */
export function fillReplyTemplate(text: string, ctx: ReplyContext): string {
  const client = ctx.clientName ?? '';
  const num = ctx.ticketNumber != null ? String(ctx.ticketNumber) : '';
  const operator = ctx.operatorName ?? '';
  const values: Record<string, string> = {
    клиент: client,
    номер: num,
    оператор: operator,
    client,
    number: num,
    operator,
  };
  return text.replace(/\{\{\s*([^{}]{1,40}?)\s*\}\}/g, (_m, key: string) => values[key.toLowerCase()] ?? '');
}

/** Настройка из хранилища — недоверенные данные: мусор отбрасываем, длину ограничиваем. */
export function parseReplyTemplates(raw: unknown): ReplyTemplate[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item, i): ReplyTemplate[] => {
    if (!item || typeof item !== 'object') return [];
    const t = item as Record<string, unknown>;
    const title = typeof t.title === 'string' ? t.title.trim().slice(0, MAX_TITLE) : '';
    const text = typeof t.text === 'string' ? t.text.slice(0, MAX_TEXT) : '';
    if (!title || !text.trim()) return [];
    const id = typeof t.id === 'string' && t.id.trim() ? t.id.trim().slice(0, 40) : `t${i}`;
    return [{ id, title, text }];
  }).slice(0, MAX_REPLY_TEMPLATES);
}
