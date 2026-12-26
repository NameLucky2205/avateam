// Адрес внутреннего почтового ящика (@avateam.ru или свой домен), как его
// вводит администратор. Чистая проверка — без базы, чтобы её можно было
// прогнать тестами и переиспользовать при создании и переименовании.

const ADDRESS_RE = /^[a-z0-9][a-z0-9._+-]*@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const MAX_LENGTH = 254;

/**
 * Нормализованный адрес ящика или причина отказа.
 * Регистр приводим к нижнему: почтовые адреса у нас сравниваются буквально.
 */
export function normalizeMailboxAddress(raw: string): { ok: true; address: string } | { ok: false; error: string } {
  const address = raw.trim().toLowerCase();
  if (address.length === 0) return { ok: false, error: 'Укажите адрес ящика' };
  if (address.length > MAX_LENGTH) return { ok: false, error: 'Слишком длинный адрес ящика' };
  if (!ADDRESS_RE.test(address)) {
    return { ok: false, error: 'Адрес ящика должен быть вида имя@домен, латиницей' };
  }
  return { ok: true, address };
}
