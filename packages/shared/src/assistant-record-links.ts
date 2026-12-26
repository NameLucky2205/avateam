/** Модель не выбирает домен ERP. Только подтверждённые в разговоре записи
 * превращаем во внутренние ссылки; внешние источники остаются внешними. */
export function normalizeAssistantRecordLinks(text: string, recordIds: Iterable<number>): string {
  const known = new Set(recordIds);
  if (!known.size) return text;
  const reference = (value: string): string | null => {
    try {
      const url = new URL(value, 'https://internal.invalid');
      if (!['http:', 'https:'].includes(url.protocol)) return null;
      const match = /^\/(?:tracker\/)?record\/(\d+)\/?$/.exec(url.pathname);
      const id = match ? Number(match[1]) : NaN;
      return Number.isSafeInteger(id) && id > 0 && known.has(id) ? `#${id}` : null;
    } catch { return null; }
  };
  // Убираем и подпись выдуманного адреса: она тоже могла содержать чужой домен.
  const markdown = text.replace(/\[[^\]\n]*\]\((https?:\/\/[^\s)]+|\/(?:tracker\/)?record\/[^\s)]+)\)/g,
    (all, url: string) => reference(url) ?? all);
  return markdown.replace(/https?:\/\/[^\s<>"'`)]+|\/(?:tracker\/)?record\/\d+(?![\w/-])(?:[?#][^\s<>"'`)]*)?/g, value => {
    const clean = value.replace(/[.,;:!?]+$/, '');
    const ref = reference(clean);
    return ref ? `${ref}${value.slice(clean.length)}` : value;
  });
}
