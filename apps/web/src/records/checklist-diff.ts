// Изменение чек-листа человеческими словами — для «Истории» и ленты.
//
// Чек-лист хранится массивом пунктов в data.checklist, и сервер пишет в
// историю «было → стало» целыми массивами. «История» печатала их как
// «[object Object], [object Object] → [object Object]…» — понять, что
// изменилось, было невозможно (жучок №178). Здесь сравниваем пункты.

export interface ChecklistPoint {
  text: string;
  done: boolean;
}

/** Пункты из сырого значения; всё, что не похоже на пункт, отбрасываем. */
export function parseChecklist(raw: unknown): ChecklistPoint[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .map((x) => ({ text: String(x.text ?? '').trim(), done: x.done === true }));
}

const q = (text: string): string => `«${text || 'без текста'}»`;

/**
 * Что изменилось: добавлен, удалён, отмечен, снята отметка, исправлен текст.
 *
 * Пункты сопоставляем по тексту. Если на том же месте ровно один пункт ушёл и
 * один пришёл — это правка текста, а не «удалён + добавлен»: так и выглядит
 * исправленная опечатка (жучок №179).
 */
export function describeChecklistChange(before: unknown, after: unknown): string[] {
  const prev = parseChecklist(before);
  const next = parseChecklist(after);
  const unmatchedPrev = prev.map((p, i) => ({ ...p, i }));
  const lines: string[] = [];
  const added: Array<ChecklistPoint & { i: number }> = [];

  next.forEach((item, i) => {
    const at = unmatchedPrev.findIndex((p) => p.text === item.text);
    if (at < 0) { added.push({ ...item, i }); return; }
    const [was] = unmatchedPrev.splice(at, 1);
    if (was && was.done !== item.done) {
      lines.push(item.done ? `отмечен пункт ${q(item.text)}` : `снята отметка с пункта ${q(item.text)}`);
    }
  });

  if (added.length === 1 && unmatchedPrev.length === 1 && added[0]!.i === unmatchedPrev[0]!.i) {
    const [was] = unmatchedPrev;
    const [now] = added;
    lines.unshift(`исправлен пункт ${q(was!.text)} → ${q(now!.text)}`);
    if (was!.done !== now!.done) lines.push(now!.done ? `отмечен пункт ${q(now!.text)}` : `снята отметка с пункта ${q(now!.text)}`);
    return lines;
  }
  for (const p of added) lines.push(`добавлен пункт ${q(p.text)}`);
  for (const p of unmatchedPrev) lines.push(`удалён пункт ${q(p.text)}`);
  if (!lines.length && prev.length === next.length && prev.some((p, i) => p.text !== next[i]?.text)) {
    lines.push('изменён порядок пунктов');
  }
  return lines;
}
