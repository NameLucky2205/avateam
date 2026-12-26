// Дни и давность для долгов и платёжного календаря: даты — строки ГГГГ-ММ-ДД
// по поясу организации, считаем в UTC, чтобы переход на летнее время не съедал день.

/** Границы давности в днях: до 30, 31–90, 91–365 и старше года — четыре колонки. */
export const AGE_LIMITS = [30, 90, 365] as const;
export const AGE_COLUMNS = AGE_LIMITS.length + 1;

const DAY_MS = 86_400_000;
const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** Сколько дней от a до b; b раньше — с минусом. */
export const daysBetween = (a: string, b: string): number => Math.round((utc(b) - utc(a)) / DAY_MS);

export const addDays = (day: string, n: number): string => new Date(utc(day) + n * DAY_MS).toISOString().slice(0, 10);

/** Понедельник недели, в которую попадает день. */
export function mondayOf(day: string): string {
  const weekday = (new Date(utc(day)).getUTCDay() + 6) % 7;
  return addDays(day, -weekday);
}

/** Колонка давности: до 30 дней (и будущее) — 0, старше года — последняя. */
export function ageIndex(days: number): number {
  const i = AGE_LIMITS.findIndex((limit) => days <= limit);
  return i === -1 ? AGE_LIMITS.length : i;
}

export const zeroAges = (): number[] => Array.from({ length: AGE_COLUMNS }, () => 0);
/** Прибавить к колонке давности (накопитель внутри одной сборки). */
export function addAt(columns: number[], i: number, v: number): void { columns[i] = (columns[i] ?? 0) + v; }
export const round2 = (v: number): number => Math.round(v * 100) / 100;
