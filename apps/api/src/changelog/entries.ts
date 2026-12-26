// Записи «Что нового»: по файлу на изменение в каталоге changes/ корня репозитория.
//
// Файл на изменение, а не общий список: ветки идут параллельно, и общий
// список в CHANGELOG.md конфликтовал бы в каждом MR. Формат и правила —
// changes/README.md. Битая запись не роняет сервер: её отбрасывает загрузка и
// ловит тест entries.test.ts в CI.

import { readFile, readdir } from 'node:fs/promises';
import type { Role } from '../auth/sessions.js';

/** Каталог записей: apps/api/src/changelog → корень репозитория. */
export const CHANGES_DIR = new URL('../../../../changes/', import.meta.url);

/** Разделы окна — в этом порядке. Новый раздел добавляется сюда и в changes/README.md. */
export const CHANGE_SECTIONS = [
  'Почта',
  'Задачи и проекты',
  'Обращения',
  'Звонки',
  'Сделки и клиенты',
  'Договоры и документы',
  'Финансы',
  'Календарь',
  'Отчёты',
  'Сотрудники и профиль',
  'Разработка',
  'Ассистент',
  'Настройки и права',
  'Общее',
] as const;
export type ChangeSection = (typeof CHANGE_SECTIONS)[number];

export type ChangeKind = 'new' | 'fix';

export interface ChangeEntry {
  /** Имя файла без .md — ключ записи. */
  slug: string;
  section: ChangeSection;
  kind: ChangeKind;
  text: string;
  /** Кому показывать; пусто — всем сотрудникам. */
  roles: Role[];
  /**
   * Запись о прошлой версии (до окна «Что нового»): сразу ложится в неё, в
   * порог новой версии не идёт и окно не открывает. null — обычная запись,
   * выходит с ближайшей выкладкой.
   */
  release: { version: string; date: string } | null;
}

/**
 * Последняя версия до окна «Что нового». Записи о более поздних версиях не
 * пишутся задним числом: их состав считает сервер, и запись с номером новее
 * сбила бы ему счёт.
 */
export const LAST_PAST_VERSION = '0.0.4';

const KINDS: Record<string, ChangeKind> = { 'новое': 'new', 'исправлено': 'fix' };
const ROLES: Record<string, Role> = { 'владелец': 'owner', 'администратор': 'admin', 'сотрудник': 'member' };
const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;
export const TEXT_MAX = 600;

function fail(slug: string, what: string): never {
  throw new Error(`changes/${slug}.md: ${what}`);
}

function parseHead(slug: string, head: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const line of head.split('\n')) {
    if (!line.trim()) continue;
    const m = /^([^:]+):(.*)$/.exec(line);
    if (!m) fail(slug, `строка шапки «${line.trim()}» — не «ключ: значение»`);
    fields.set(m[1]!.trim().toLowerCase(), m[2]!.trim());
  }
  return fields;
}

function parseRoles(slug: string, raw: string | undefined): Role[] {
  if (!raw) return [];
  return raw.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean).map((w) => {
    const role = ROLES[w];
    if (!role) fail(slug, `кому «${w}» — допустимо: ${Object.keys(ROLES).join(', ')}`);
    return role;
  });
}

function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Сравнить номера MAJOR.MINOR.PATCH как числа. */
function versionLE(a: string, b: string): boolean {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]!;
  return true;
}

function parsePastRelease(slug: string, version: string | undefined, date: string | undefined): ChangeEntry['release'] {
  if (!version && !date) return null;
  if (!version || !date) fail(slug, '«версия» и «дата» указываются вместе — только для записи о прошлой версии');
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail(slug, `версия «${version}» — не MAJOR.MINOR.PATCH`);
  if (!versionLE(version, LAST_PAST_VERSION)) {
    fail(slug, `версия ${version}: задним числом пишутся только версии ${LAST_PAST_VERSION} и раньше — новые считает сервер`);
  }
  if (!isRealDate(date)) fail(slug, `дата «${date}» — не ГГГГ-ММ-ДД`);
  return { version, date };
}

/** Разобрать запись. Ошибка называет файл и что в нём не так. */
export function parseChangeEntry(slug: string, raw: string): ChangeEntry {
  if (!SLUG_RE.test(slug)) fail(slug, 'имя файла — латиница в нижнем регистре, цифры и дефисы');
  const m = /^\s*---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!m) fail(slug, 'нет шапки между строками «---»');
  const fields = parseHead(slug, m[1]!.replace(/\r/g, ''));
  const section = fields.get('раздел') ?? '';
  if (!(CHANGE_SECTIONS as readonly string[]).includes(section)) {
    fail(slug, `раздел «${section}» — допустимо: ${CHANGE_SECTIONS.join(', ')}`);
  }
  const kindWord = (fields.get('тип') ?? '').toLowerCase();
  const kind = KINDS[kindWord];
  if (!kind) fail(slug, `тип «${kindWord}» — допустимо: новое, исправлено`);
  const text = m[2]!.replace(/\s+/g, ' ').trim();
  if (!text) fail(slug, 'нет текста под шапкой');
  if (text.length > TEXT_MAX) fail(slug, `текст длиннее ${TEXT_MAX} символов — одна-две фразы`);
  return {
    slug, section: section as ChangeSection, kind, text,
    roles: parseRoles(slug, fields.get('кому')),
    release: parsePastRelease(slug, fields.get('версия'), fields.get('дата')),
  };
}

/** Все записи каталога; битые — в errors, а не исключением: сервер стартует и без них. */
export async function loadChangeEntries(dir: URL): Promise<{ entries: ChangeEntry[]; errors: string[] }> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.md') && f !== 'README.md').sort();
  const entries: ChangeEntry[] = [];
  const errors: string[] = [];
  for (const file of files) {
    try {
      entries.push(parseChangeEntry(file.slice(0, -3), await readFile(new URL(file, dir), 'utf8')));
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  return { entries, errors };
}
