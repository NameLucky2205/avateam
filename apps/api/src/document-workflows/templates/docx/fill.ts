// Заполнение шаблона .docx на месте: docxtemplater меняет только текст тегов,
// поэтому оформление Word (шрифты, таблицы, колонтитулы, нумерация пунктов)
// остаётся как в шаблоне. Старый генератор строил документ заново из строк —
// всё оформление терялось, договор выходил сплошным Times 12.
//
// Движку не доверяем ничего, кроме подстановки: свой parser пускает только
// ключи каталога (fields.ts), а циклы, условия, {{@…}} и смена разделителей
// отключены. Пустое обязательное поле — не пустота в договоре, а отказ со
// списком того, что заполнить.

import Docxtemplater from 'docxtemplater';
import PizZip from 'pizzip';
import { checkTag, summarizeTags, type TemplateTag } from '../fields.js';
import { missingFields, type FieldValues, type MissingField } from '../field-values.js';
import { CT, inspectDocx } from './inspect.js';
import { collapseDotsInZip, markEmptyOptional, markTrailingDot } from './dots.js';

/** Отказ формировать или принять шаблон: всё, что не так, одним списком. */
export class TemplateError extends Error {
  readonly status = 422;
  constructor(readonly problems: readonly string[], readonly missing: readonly MissingField[] = []) {
    super(problems.join('; '));
    this.name = 'TemplateError';
  }
}

interface DxtError { properties?: { id?: string; xtag?: string; context?: string; rootError?: unknown; errors?: DxtError[] } }

const LOOP_ERRORS = new Set(['unclosed_loop', 'unopened_loop', 'closing_tag_does_not_match_opening_tag',
  'unbalanced_loop_tags', 'loop_position_invalid']);

/** Ошибка движка → фраза для человека: что не так и в каком теге. */
function describe(error: DxtError): string {
  const p = error.properties ?? {};
  const tag = String(p.xtag ?? p.context ?? '').slice(0, 60);
  if (p.id === 'scopeparser_compilation_failed' && p.rootError instanceof Error) return p.rootError.message;
  if (p.id === 'unclosed_tag') return `Не закрыто поле «{{${tag}» — добавьте «}}»`;
  if (p.id === 'unopened_tag') return `Лишние «}}» после «${tag}» — у поля нет открывающих «{{»`;
  if (p.id === 'duplicate_open_tag') return `Два «{{» подряд в «${tag}»`;
  if (p.id === 'duplicate_close_tag') return `Два «}}» подряд в «${tag}»`;
  if (p.id && LOOP_ERRORS.has(p.id)) return `Циклы и условия ({{#…}}, {{/…}}, {{^…}}) в шаблонах не поддерживаются: «${tag}»`;
  return tag ? `Не удалось разобрать поле «${tag}»` : 'Не удалось разобрать поля шаблона — пересохраните документ в Word';
}

function problemsOf(error: unknown): string[] {
  const e = error as DxtError;
  if (!e?.properties) throw error;   // не ошибка шаблона — пусть увидит общий обработчик
  const list = e.properties.errors?.length ? e.properties.errors : [e];
  return [...new Set(list.map(describe))];
}

interface Engine { doc: Docxtemplater<PizZip>; tags: TemplateTag[] }

interface TargetsDoc { invertedContentTypes?: Record<string, string[]>; targets: string[] }

/**
 * Концевые сноски. Тело, колонтитулы и сноски внизу страницы docxtemplater
 * разбирает сам, а word/endnotes.xml пропускает: поле в концевой сноске
 * осталось бы в договоре как есть, «{{party.inn}}», и проверка шаблона его бы
 * не увидела (жучок №223). Модуль добавляет часть в список разбираемых — с теми
 * же правилами полей. Новый на каждый документ: модуль привязывается к одному.
 */
function endnotesModule() {
  return {
    name: 'AvateamEndnotes',
    getFileType({ doc }: { doc: TargetsDoc }): undefined {
      for (const target of doc.invertedContentTypes?.[`${CT}endnotes+xml`] ?? []) doc.targets.push(target);
      return undefined;
    },
  };
}

/**
 * Движок с нашим parser. Он вызывается на каждый тег при разборе шаблона —
 * там и отсеиваем всё, кроме полей каталога, и запоминаем список полей.
 */
function engine(buf: Buffer, values: FieldValues | null, missing: TemplateTag[]): Engine {
  inspectDocx(buf, 'template');
  const tags: TemplateTag[] = [];
  const parser = (raw: string, meta?: { tag?: { module?: string } }) => {
    const check = checkTag(raw, meta?.tag?.module);
    if (!check.ok) throw new Error(check.message);
    tags.push(check.tag);
    return { get: () => markTrailingDot(values?.get(check.tag.key) || undefined) };
  };
  const doc = new Docxtemplater(new PizZip(buf), {
    delimiters: { start: '{{', end: '}}' },
    syntax: { changeDelimiterPrefix: null },
    paragraphLoop: false,
    linebreaks: true,
    stripInvalidXMLChars: true,
    errorLogging: false,
    modules: [endnotesModule()],
    parser,
    nullGetter: (part) => {
      const check = checkTag(String(part.value));
      if (check.ok && !check.tag.optional) missing.push(check.tag);
      return check.ok && check.tag.optional ? markEmptyOptional() : '';
    },
  });
  return { doc, tags };
}

/** Разбор шаблона при загрузке: список полей или отказ со всеми проблемами сразу. */
export function analyzeTemplate(buf: Buffer): { fields: TemplateTag[] } {
  try {
    return { fields: summarizeTags(engine(buf, null, []).tags) };
  } catch (error) {
    if (error instanceof Error && error.name === 'DocxError') throw error;
    throw new TemplateError(problemsOf(error));
  }
}

/** Заполнить шаблон значениями. Пустое обязательное поле — TemplateError со списком. */
export function fillTemplate(buf: Buffer, values: FieldValues): Buffer {
  const missing: TemplateTag[] = [];
  let doc: Docxtemplater<PizZip>;
  try {
    doc = engine(buf, values, missing).doc;
    doc.render();
  } catch (error) {
    if (error instanceof Error && error.name === 'DocxError') throw error;
    throw new TemplateError(problemsOf(error));
  }
  if (missing.length) {
    const list = missingFields(summarizeTags(missing), new Map());
    throw new TemplateError([`Заполните поля: ${list.map((m) => m.label).join(', ')}`], list);
  }
  collapseDotsInZip(doc.getZip());
  return doc.toBuffer({ compression: 'DEFLATE' });
}
