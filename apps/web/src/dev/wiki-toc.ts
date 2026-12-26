// Чистые функции для оглавления «На странице» в вики проекта (GitLab #398, Figma 461:6210).

export interface WikiHeadingItem {
  id: string;
  level: 1 | 2 | 3;
  text: string;
  index: number;
}

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Извлекает заголовки h1–h3 из HTML-блоков статьи вики для правого оглавления. */
export function extractWikiHeadings(blocks: ReadonlyArray<{ type: string; html?: string }> | null | undefined): WikiHeadingItem[] {
  if (!blocks || !blocks.length) return [];
  const out: WikiHeadingItem[] = [];
  const headingRe = /<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  let index = 0;
  for (const block of blocks) {
    if (block.type !== 'text' || typeof block.html !== 'string') continue;
    for (const match of block.html.matchAll(headingRe)) {
      const level = Number(match[1]) as 1 | 2 | 3;
      const text = stripHtmlTags(match[2] ?? '');
      if (!text) continue;
      out.push({
        id: `wiki-heading-${index}`,
        level,
        text,
        index,
      });
      index += 1;
    }
  }
  return out;
}

/** Форматирует короткую дату ДД.ММ для карточек релиза в вики. */
export function shortWikiDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`;
}
