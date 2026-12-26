// Разбор строки адресов для поля «Кому/Копия/СК» с чипами.
//
// Композер и сервер по-прежнему обмениваются строкой «a@x.ru, b@y.ru», а поле
// показывает готовые адреса чипами и отдельно — набираемый. Чистые функции —
// чтобы правила склейки и разбора проверялись без браузера.

const SEPARATOR = /[,;]/;
const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

/** Похоже ли на адрес — чип с явной опечаткой подсвечивается сразу. */
export function isEmailLike(value: string): boolean {
  return EMAIL_RE.test(value.trim());
}

/** Строка для v-model: готовые адреса и набираемый, через «, ». */
export function composeAddresses(chips: readonly string[], draft: string): string {
  return [...chips, draft.trim()].filter((s) => s.length > 0).join(', ');
}

/** Добавить адрес, если такого ещё нет (без учёта регистра). Из «Имя <a@x.ru>» берётся адрес. */
export function addChip(chips: readonly string[], address: string): string[] {
  const a = (/<([^<>\s]+@[^<>\s]+)>/.exec(address)?.[1] ?? address).trim();
  if (!a) return [...chips];
  return chips.some((c) => c.toLowerCase() === a.toLowerCase()) ? [...chips] : [...chips, a];
}

/**
 * Разобрать набранное: всё до последнего разделителя — готовые адреса, хвост —
 * то, что человек ещё печатает. Вставка «a@x.ru; b@y.ru, » даёт два чипа.
 */
export function splitTyped(chips: readonly string[], typed: string): { chips: string[]; draft: string } {
  const parts = typed.split(SEPARATOR);
  // Пробел после запятой — не начало нового адреса.
  const draft = (parts.pop() ?? '').trimStart();
  return { chips: parts.reduce<string[]>((acc, p) => addChip(acc, p), [...chips]), draft };
}

/** Значение, пришедшее извне (ответ, черновик): все адреса — готовые чипы. */
export function chipsFromValue(value: string): string[] {
  return value.split(SEPARATOR).reduce<string[]>((acc, p) => addChip(acc, p), []);
}
