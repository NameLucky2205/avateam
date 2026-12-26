// Текст ошибки IMAP, по которому видно, что ответил сервер.
//
// imapflow на любой отказ сервера (NO/BAD) бросает Error('Command failed'), а
// сам ответ кладёт в поля responseStatus, responseText, serverResponseCode и
// executedCommand. Мы сохраняли только message, и в журнале и в строке ящика
// оставалось голое «Command failed»: внешний ящик (например, user@outlook.example) сутки через раз
// падал так, и понять, что сказал Outlook, было нельзя (07.11.2026).

/** Поля, которые imapflow добавляет к ошибке отказа сервера. */
interface ImapFailureFields {
  responseStatus?: unknown;
  responseText?: unknown;
  serverResponseCode?: unknown;
  executedCommand?: unknown;
}

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * Имя команды без тега и аргументов: «4 SELECT "INBOX"» → «SELECT».
 * Аргументы не выносим — у AUTHENTICATE там ключ доступа.
 */
function commandName(executed: unknown): string {
  const verb = text(executed).split(/\s+/)[1] ?? '';
  return /^[A-Z][A-Z0-9-]*$/i.test(verb) ? verb.toUpperCase() : '';
}

/** Ответ сервера: «BAD [КОД] текст»; код не повторяем, если он уже в тексте. */
function serverReply(f: ImapFailureFields): string {
  const status = text(f.responseStatus);
  const reply = text(f.responseText);
  const code = text(f.serverResponseCode);
  const codePart = code && !reply.includes(code) ? `[${code}]` : '';
  return [status, codePart, reply].filter(Boolean).join(' ');
}

/** Сообщение ошибки IMAP вместе с ответом сервера, если он есть. */
export function describeImapError(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const f = e as Error & ImapFailureFields;
  const reply = serverReply(f);
  if (!reply) return e.message;
  const cmd = commandName(f.executedCommand);
  return `${e.message} (${cmd ? `${cmd}: ` : ''}${reply})`;
}
