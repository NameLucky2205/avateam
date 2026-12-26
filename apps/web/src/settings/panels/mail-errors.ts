// Ошибки почтового подключения — человеческим языком.
//
// В строке ящика печаталась сырая строка провайдера, обрезанная многоточием:
// «C00C514CAE7C0000:error:0A00010B:SSL routines:tls_validate_record_header:
// wrong version number:../deps/openssl/...». По ней нельзя ни понять, что
// случилось, ни решить, что делать. Разбираем частые случаи и говорим, что
// проверить; исходный текст остаётся — он нужен при разборе редких отказов.

export interface MailErrorHint {
  /** Что случилось, одной фразой. */
  title: string;
  /** Что с этим делать. */
  hint: string;
}

interface Rule {
  test: RegExp;
  title: string;
  hint: string;
}

const RULES: readonly Rule[] = [
  {
    test: /wrong version number|SSL routines|tls_validate_record_header/i,
    title: 'Сервер отвечает не по защищённому протоколу',
    hint: 'Обычно это несовпадение порта и режима шифрования: для IMAP с SSL нужен порт 993, для STARTTLS — 143.',
  },
  {
    test: /certificate|self.signed|CERT_/i,
    title: 'Сертификат сервера не принят',
    hint: 'Проверьте адрес сервера: обычно так отвечает промежуточный прокси или неверный хост.',
  },
  {
    test: /AUTHENTICATIONFAILED|Invalid credentials|LOGIN failed|auth.*fail/i,
    title: 'Сервер не принял логин или пароль',
    hint: 'Для Яндекса, Mail.ru и Outlook нужен пароль приложения, а не пароль от учётной записи.',
  },
  {
    test: /ENOTFOUND|EAI_AGAIN|getaddrinfo/i,
    title: 'Адрес сервера не найден',
    hint: 'Проверьте написание адреса IMAP-сервера — похоже на опечатку в имени хоста.',
  },
  {
    test: /ETIMEDOUT|timeout|ECONNREFUSED|ECONNRESET/i,
    title: 'Сервер не отвечает',
    hint: 'Либо закрыт порт, либо провайдер блокирует подключение. Проверьте порт и доступность сервера.',
  },
  {
    test: /Too many|rate limit|throttl/i,
    title: 'Слишком частые подключения',
    hint: 'Почтовый сервер временно ограничил доступ. Попробуйте позже или уменьшите частоту проверки.',
  },
];

/** Разобрать ошибку подключения. null — случай незнакомый, показываем как есть. */
export function explainMailError(raw: string | null | undefined): MailErrorHint | null {
  if (!raw) return null;
  const rule = RULES.find((r) => r.test.test(raw));
  return rule ? { title: rule.title, hint: rule.hint } : null;
}
