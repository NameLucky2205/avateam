/**
 * Подпись человека в SQL — одна на всё приложение.
 *
 * Правило простое: имя с фамилией, а если их нет — логин. Пустая подпись в
 * списке неотличима от разделителя, поэтому запасной путь обязателен.
 *
 * Отдельный файл нужен потому, что выражение разошлось по запросам в пяти
 * вариантах, и один из них — на карточке доски — брал только `name`. Выходило,
 * что в фильтре «Иван Петров», а на карточке «Иван», инициалы «И» вместо
 * «ИП», и два тезки на доске неразличимы.
 */

/** SQL-выражение подписи для таблицы users под псевдонимом alias. */
export function displayNameSql(alias: string): string {
  const a = alias.replace(/[^a-zA-Z0-9_]/g, '');
  if (!a) throw new Error('displayNameSql: псевдоним таблицы обязателен');
  return `COALESCE(NULLIF(TRIM(COALESCE(${a}.name, '') || ' ' || COALESCE(${a}.surname, '')), ''), ${a}.login)`;
}

/** Сравнение подписей без регистра и крайних пробелов. */
function same(a: string, b: string | null | undefined): boolean {
  return a.trim().toLowerCase() === (b ?? '').trim().toLowerCase();
}

/**
 * Фамилия, которую стоит хранить: не повтор имени, почты или логина-почты.
 *
 * Пользователя с логином-email завели так, что и имя, и фамилия стали его
 * адресом, — и везде, в исполнителях, ленте и журнале, он подписывался
 * «user@mail.example.com user@mail.example.com» (жучок №234).
 * Повтор ничего не сообщает, поэтому такая «фамилия» не сохраняется.
 */
export function distinctSurname(
  name: string, surname: string | null | undefined, login?: string | null, email?: string | null,
): string {
  const s = (surname ?? '').trim();
  if (!s) return '';
  // Логин сравниваем, только если это почта: латинская фамилия «Petrov» при
  // логине «petrov» — настоящая фамилия, а не повтор.
  const loginIsEmail = (login ?? '').includes('@');
  if (same(s, name) || same(s, email) || (loginIsEmail && same(s, login))) return '';
  return s;
}

/** Подпись «имя фамилия»: одинаковые части не склеиваются; пусто — null. */
export function personDisplayName(name: string | null | undefined, surname: string | null | undefined): string | null {
  const n = (name ?? '').trim();
  const s = distinctSurname(n, surname);
  const full = [n, s].filter(Boolean).join(' ');
  return full.length > 0 ? full : null;
}
