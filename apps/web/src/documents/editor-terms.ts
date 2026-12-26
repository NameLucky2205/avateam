import { t } from '@/i18n';
// Начальные значения окна «Условия и исполнение» — без Vue, чтобы проверялись тестами.

/**
 * Сумма для поля «Стоимость»: своя у дела, а без неё — из карточки договора
 * (GitLab #123: поле было пустым при договоре на 12 000 ₽).
 */
export function initialAmount(termsAmount: number | null, recordAmount: number | null): { text: string; fromCard: boolean } {
  if (termsAmount != null) return { text: String(termsAmount), fromCard: false };
  if (recordAmount != null) return { text: String(recordAmount), fromCard: true };
  return { text: '', fromCard: false };
}

/** Русская запись суммы: пробелы отделяют только полные группы по три цифры. */
export function normalizeAmount(value: string | number | null, inheritedAmount?: number): { amount: number | null; error: string; fromCard: boolean } {
  const empty = { amount: null, error: '', fromCard: false };
  const invalid = { ...empty, error: t('Введите сумму числом, например 1 700 000,50.') };
  const precision = { ...empty, error: t('Укажите сумму с точностью до копеек.') };
  if (value === null) return empty;
  let amount: number;
  if (typeof value === 'number') {
    amount = value;
  } else {
    if (value.length > 128) return invalid;
    const input = value.trim();
    if (input === '') return empty;
    if (!/^[+-]?(?:(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,]\d+)?|[.,]\d+)$/.test(input)) return invalid;
    // До Number: длинная дробь не должна округлиться до допустимого числа.
    if ((input.split(/[.,]/)[1] ?? '').replace(/0+$/, '').length > 2) return precision;
    amount = Number(input.replace(/[ \u00a0\u202f]/g, '').replace(',', '.'));
  }
  if (!Number.isFinite(amount)) return invalid;
  if (amount < 0) return { ...empty, error: t('Укажите сумму не меньше нуля.') };
  // Начальная сумма карточки не становится собственной, даже если она legacy.
  if (typeof value === 'number' && amount === inheritedAmount) return { ...empty, fromCard: true };
  if (amount > 999_999_999_999) return { ...empty, error: t('Укажите сумму не больше 999 999 999 999.') };
  if (Math.round(amount * 100) / 100 !== amount) return precision;
  if (amount === inheritedAmount) return { ...empty, fromCard: true };
  return { amount, error: '', fromCard: false };
}
