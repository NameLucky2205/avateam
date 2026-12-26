// Разбор тегов шаблона договора: {{party.inn}}, {{party.kpp?}}.
//
// Тег пишет человек в Word, поэтому ответ на ошибку — подсказка с ближайшим
// полем, а не «ошибка валидации». И главное: до движка шаблонов доходит только
// имя поля из каталога. Выражения, циклы, условия и вставка сырой разметки
// ({{@…}}) отклоняются здесь — шаблон, загруженный администратором, не должен
// уметь ничего, кроме подстановки значений. Старый генератор тоже проверял
// путь, но молча ставил пустое вместо неизвестного поля.

import { TEMPLATE_FIELDS, templateFieldByKey } from '@avateam/shared';

export interface TemplateTag {
  readonly key: string;
  readonly optional: boolean;
}

export type TagCheck =
  | { readonly ok: true; readonly tag: TemplateTag }
  | { readonly ok: false; readonly message: string };

const MAX_TAG_LENGTH = 120;
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const LOOP_PREFIXES = ['#', '/', '^', '-'];

const fail = (message: string): TagCheck => ({ ok: false, message });
const shown = (raw: string): string => `{{${raw.trim().slice(0, 60)}}}`;

/** Тег с префиксом движка: цикл, условие или вставка разметки. */
function moduleProblem(raw: string, module?: string): string | null {
  const head = raw.trim().charAt(0);
  if (module === 'rawxml' || head === '@') {
    return `Вставка разметки {{@…}} в шаблонах не поддерживается: ${shown(raw)}`;
  }
  if (module === 'loop' || LOOP_PREFIXES.includes(head)) {
    return `Циклы и условия ({{#…}}, {{/…}}, {{^…}}) в шаблонах не поддерживаются: ${shown(raw)}`;
  }
  return module ? `Неподдерживаемый тег ${shown(raw)}` : null;
}

/**
 * Проверка одного тега. raw — то, что стоит между {{ и }}; module — признак
 * docxtemplater (loop, rawxml), если движок сам распознал особый тег.
 */
export function checkTag(raw: string, module?: string): TagCheck {
  const problem = moduleProblem(raw, module);
  if (problem) return fail(problem);
  const trimmed = raw.trim();
  if (!trimmed) return fail('Пустое поле {{}} — впишите имя поля, например {{party.inn}}');
  if (trimmed.length > MAX_TAG_LENGTH) return fail(`Слишком длинный тег ${shown(raw)}`);

  const optional = trimmed.endsWith('?');
  const name = (optional ? trimmed.slice(0, -1) : trimmed).trim();
  if (name.split('.').some((part) => FORBIDDEN_SEGMENTS.has(part.toLowerCase()))) {
    return fail(`Недопустимое имя поля ${shown(raw)}`);
  }
  if (!/^[A-Za-z0-9_.]+$/.test(name)) {
    return fail(`В поле ${shown(raw)} можно писать только имя поля из списка — без выражений и формул`);
  }
  // Word автозаменой поднимает первую букву предложения: {{Party.inn}} — то же поле.
  const key = name.toLowerCase();
  if (templateFieldByKey(key)) return { ok: true, tag: { key, optional } };
  const hint = suggestField(key);
  return fail(hint ? `Неизвестное поле {{${name}}} — возможно, {{${hint}}}`
    : `Неизвестное поле {{${name}}}. Список полей — в разделе «Поля».`);
}

/** Расстояние Дамерау — Левенштейна: перестановка соседних букв — одна правка. */
function editDistance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const row = rows[i]!;
      row[j] = Math.min(rows[i - 1]![j]! + 1, row[j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j]!, rows[i - 2]![j - 2]! + 1);
      }
    }
  }
  return rows[a.length]![b.length]!;
}

/**
 * Ближайшее поле каталога. Без группы («inn») сравниваем с хвостом ключа — и
 * первым в каталоге окажется поле контрагента: в договоре о нём речь чаще.
 */
export function suggestField(input: string): string | null {
  const key = input.toLowerCase();
  let best: { key: string; distance: number } | null = null;
  for (const field of TEMPLATE_FIELDS) {
    const target = key.includes('.') ? field.key : field.key.split('.')[1] ?? field.key;
    const distance = editDistance(key, target);
    if (!best || distance < best.distance) best = { key: field.key, distance };
  }
  const limit = key.length <= 4 ? 1 : 2;
  return best && best.distance <= limit ? best.key : null;
}

/** Поля шаблона без повторов: обязательное хоть в одном месте — обязательное. */
export function summarizeTags(tags: readonly TemplateTag[]): TemplateTag[] {
  const order: string[] = [];
  const required = new Map<string, boolean>();
  for (const tag of tags) {
    if (!required.has(tag.key)) order.push(tag.key);
    required.set(tag.key, (required.get(tag.key) ?? false) || !tag.optional);
  }
  return order.map((key) => ({ key, optional: !required.get(key) }));
}
