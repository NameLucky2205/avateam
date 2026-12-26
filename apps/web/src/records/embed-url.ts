/**
 * Ссылка на внешний документ → адрес для показа внутри записи.
 *
 * Ссылку на таблицу или макет вставляют в задачу постоянно, и до сих пор она
 * оставалась синим текстом: чтобы понять, о чём речь, приходилось открывать
 * вкладку. Google и Figma отдают собственный адрес для встраивания — им и
 * пользуемся, ничего не проксируя и не храня у себя.
 *
 * Важно про доступ: встраивание показывает документ только тому, у кого есть
 * к нему доступ (по ссылке или по учётной записи Google/Figma). Чужой документ
 * покажет окно входа, а не содержимое, — это правило сервиса, не наше.
 *
 * Чистые функции без Vue: их проверяют тестами (embed-url.test.ts).
 */

import { i18n, t } from '@/i18n';

export type EmbedKind = 'google-doc' | 'google-sheet' | 'google-slide' | 'figma';

export interface Embed {
  kind: EmbedKind;
  /** Адрес для iframe. */
  src: string;
  /** Исходная ссылка — её показываем подписью и по ней открывают оригинал. */
  href: string;
  /** Человеческое имя сервиса для подписи. */
  label: string;
}

const GOOGLE_KINDS: ReadonlyArray<{ path: string; kind: EmbedKind; label: string; tail: string }> = [
  { path: 'document', kind: 'google-doc', label: i18n('Google Документ'), tail: 'preview' },
  { path: 'spreadsheets', kind: 'google-sheet', label: i18n('Google Таблица'), tail: 'preview' },
  { path: 'presentation', kind: 'google-slide', label: i18n('Google Презентация'), tail: 'embed' },
];

/** Хосты Figma, у которых есть встраивание. */
const FIGMA_HOSTS = new Set(['figma.com', 'www.figma.com']);
/** Разделы Figma, которые умеет показывать embed. */
const FIGMA_SECTIONS = new Set(['file', 'design', 'board', 'proto', 'slides']);

function parse(raw: string): URL | null {
  try {
    const url = new URL(raw.trim());
    return url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** Разобрать ссылку. null — обычная ссылка, встраивать нечего. */
export function embedOf(raw: string): Embed | null {
  const url = parse(raw);
  if (!url) return null;

  if (url.hostname === 'docs.google.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    const found = GOOGLE_KINDS.find((k) => k.path === parts[0]);
    const id = parts[1] === 'd' ? parts[2] : null;
    if (!found || !id) return null;
    return {
      kind: found.kind,
      src: `https://docs.google.com/${found.path}/d/${id}/${found.tail}`,
      href: url.toString(),
      label: t(found.label),
    };
  }

  if (FIGMA_HOSTS.has(url.hostname)) {
    const section = url.pathname.split('/').filter(Boolean)[0];
    if (!section || !FIGMA_SECTIONS.has(section)) return null;
    // Свой хост встраивания: у Figma это embed.figma.com с тем же путём.
    const src = new URL(url.toString());
    src.hostname = 'embed.figma.com';
    src.searchParams.set('embed-host', 'avateam');
    return { kind: 'figma', src: src.toString(), href: url.toString(), label: 'Figma' };
  }

  return null;
}

/** Умеем ли показать эту ссылку внутри записи. */
export function isEmbeddable(raw: string): boolean {
  return embedOf(raw) !== null;
}
