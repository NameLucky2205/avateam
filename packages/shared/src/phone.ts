/**
 * Ключ телефона: один номер — один ключ, как бы его ни записали.
 *
 * Было: контакт искался по телефону строкой как есть. На проде у 2 285
 * контактов номера записаны вразнобой (8…, 7…, +7 (…) …), и клиент WhatsApp
 * («+7…») в 96 % случаев не находил свою карточку — заводился дубль.
 *
 * Те же правила — в SQL-функциях phone_key / phone_keys (миграция 0131):
 * сравнение идёт в базе, и правила обязаны совпадать.
 */
const MIN_DIGITS = 10;

/** «+7 (900) 123-45-67», «89001234567», «9001234567» → «79001234567»; не номер — null. */
export function phoneKey(raw: string | null | undefined): string | null {
  const digits = String(raw ?? '').replace(/\D/g, '');
  let key = digits;
  if (/^8\d{10}$/.test(digits)) key = `7${digits.slice(1)}`;
  else if (/^9\d{9}$/.test(digits)) key = `7${digits}`;
  return key.length >= MIN_DIGITS ? key : null;
}

/** Несколько номеров в одном поле (через «,», «;», «/», перенос строки) → ключи без дублей. */
export function phoneKeys(raw: string | null | undefined): string[] {
  const keys = String(raw ?? '').split(/[,;/\n]/).map(phoneKey).filter((k): k is string => k != null);
  return [...new Set(keys)];
}
