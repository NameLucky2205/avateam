/**
 * ИНН организации с верной контрольной суммой из девяти первых цифр.
 *
 * Сервер проверяет контрольную сумму ИНН при записи карточки (жучок №118),
 * поэтому «случайный» ИНН из метки времени тесты больше сохранить не могут.
 */
export function validInnFrom(head: string): string {
  if (!/^\d{9}$/.test(head)) throw new Error(`Нужно девять цифр, получено «${head}»`);
  const weights = [2, 4, 10, 3, 5, 9, 4, 6, 8];
  const check = weights.reduce((sum, w, i) => sum + w * Number(head[i]), 0) % 11 % 10;
  return `${head}${check}`;
}
