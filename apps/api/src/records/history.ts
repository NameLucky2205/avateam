import { pool } from '../db.js';
import { boardHistoryText, isBoardHistoryKind, loadBoardNames } from '../record-history-board.js';
import { visibleFieldChanges } from '../permissions.js';
import { RELEASE_FEED_KIND } from '../dev/release-feed-kind.js';
import { recordVisibleTo, type Viewer } from './scope.js';
import { enrichFieldChangeGroups, hiddenFieldsOfRecord, nameReleaseChanges } from './feed.js';

// ─── История изменений записи (audit) ───────────────────────────────────────

export interface HistoryEntry {
  id: number;
  kind: 'field' | 'status' | 'move' | 'assignee' | 'merge' | 'board' | TextHistoryKind;
  authorId: number | null;
  authorName: string | null;
  createdAt: string;
  changes?: { key: string; label: string; old: unknown; new: unknown }[];
  /** Для kind='assignee' и 'merge': готовая строка («назначен исполнитель: Имя», «присоединил запись #12»). */
  text?: string | null;
  fromName?: string | null;
  toName?: string | null;
  fromTypeKey?: string;
  toTypeKey?: string;
}

/**
 * Служебные действия, которые «История» показывает готовой строкой из ленты:
 * файлы (приложил, переименовал, удалил — жучок №176), правка описания и
 * созданная подзадача (жучок №180). Раньше ни того, ни другого в истории не
 * было вовсе.
 */
// Корзина и «На удаление» (GitLab #105): кто убрал запись и кто вернул.
// «blocker» — задачу завершили при открытом блокере (dev/blocked-close.ts).
const TEXT_HISTORY_KINDS = ['attachment', 'page', 'child', 'trash', 'delete_request', 'blocker', 'project_roles', RELEASE_FEED_KIND] as const;
type TextHistoryKind = (typeof TEXT_HISTORY_KINDS)[number];
function isTextHistoryKind(kind: unknown): kind is TextHistoryKind {
  return (TEXT_HISTORY_KINDS as readonly unknown[]).includes(kind);
}

/** Аудит-таймлайн записи: изменения полей, смены статуса, перемещения типа. 404 если не видна. */
export async function recordHistory(recordId: number, viewer: Viewer): Promise<HistoryEntry[]> {
  if (!(await recordVisibleTo(recordId, viewer))) {
    throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  }
  const rows = (await pool.query(
    `SELECT a.id, a.type, a.payload, a.text, a.author_id AS "authorId", a.created_at AS "createdAt",
            NULLIF(trim(COALESCE(u.name,'')||' '||COALESCE(u.surname,'')), '') AS "authorName"
       FROM record_actions a
       LEFT JOIN users u ON u.id = a.author_id
      WHERE a.record_id=$1 AND a.type IN ('field_change','status_change','system')
        ${viewer.isStaff === true ? '' : 'AND a.is_hidden=false'}
      ORDER BY a.id DESC`,
    [recordId]
  )).rows as {
    id: number; type: string; payload: Record<string, unknown> | null; text: string | null;
    authorId: number | null; createdAt: string; authorName: string | null;
  }[];

  // Соберём id статусов из status_change для резолва имён одним запросом.
  const statusIds = new Set<number>();
  for (const r of rows) {
    if (r.type === 'status_change') {
      if (typeof r.payload?.from === 'number') statusIds.add(r.payload.from);
      if (typeof r.payload?.to === 'number') statusIds.add(r.payload.to);
    }
  }
  const nameById = new Map<number, string>();
  if (statusIds.size) {
    const sr = (await pool.query(
      'SELECT id, name FROM statuses WHERE id = ANY($1::bigint[])', [[...statusIds]]
    )).rows as { id: number; name: string }[];
    for (const s of sr) nameById.set(s.id, s.name);
  }
  const boardNames = await loadBoardNames(
    rows.filter((r) => r.type === 'system' && isBoardHistoryKind(r.payload?.kind)).map((r) => r.payload ?? {}));

  // Скрытые от роли поля не попадают в историю ни значением, ни строкой (жучок №235).
  const hidden = await hiddenFieldsOfRecord(recordId, viewer);
  const out: HistoryEntry[] = [];
  const fieldEntryIndices: number[] = [];
  const fieldChangeGroups: { key: string; label: string; old: unknown; new: unknown }[][] = [];
  for (const r of rows) {
    const base = { id: r.id, authorId: r.authorId, authorName: r.authorName, createdAt: r.createdAt };
    if (r.type === 'field_change') {
      const all = Array.isArray(r.payload?.changes) ? r.payload.changes : [];
      const changes = visibleFieldChanges<{ key: string; label: string; old: unknown; new: unknown }>(all, hidden);
      if (all.length > 0 && changes.length === 0) continue;
      fieldEntryIndices.push(out.length);
      fieldChangeGroups.push(changes);
      out.push({ ...base, kind: 'field', changes });
    } else if (r.type === 'status_change') {
      out.push({
        ...base, kind: 'status',
        fromName: typeof r.payload?.from === 'number' ? (nameById.get(r.payload.from) ?? null) : null,
        toName: typeof r.payload?.to === 'number' ? (nameById.get(r.payload.to) ?? null) : null,
      });
    } else if (r.type === 'system' && r.payload?.kind === 'move') {
      out.push({
        ...base,
        kind: 'move',
        fromTypeKey: r.payload.fromTypeKey as string | undefined,
        toTypeKey: r.payload.toTypeKey as string | undefined,
      });
    } else if (r.type === 'system' && r.payload?.kind === 'assignee') {
      /*
       * Смена исполнителя — тоже история.
       *
       * В ленту она писалась, а в историю не попадала: на вопрос «кто снял с
       * меня задачу и когда» ответа не было. Текст уже готов в самом действии
       * («назначен исполнитель: Пётр»), поэтому берём его как есть.
       */
      out.push({ ...base, kind: 'assignee', text: r.text ?? null });
    } else if (r.type === 'system' && r.payload?.kind === 'merge') {
      // Объединение: источник удалён навсегда, и только эта строка помнит,
      // откуда в ленте взялись его сообщения (records-merge.ts).
      out.push({ ...base, kind: 'merge', text: r.text ?? null });
    } else if (r.type === 'system' && isTextHistoryKind(r.payload?.kind)) {
      out.push({ ...base, kind: r.payload.kind, text: r.text ?? null });
    } else if (r.type === 'system' && isBoardHistoryKind(r.payload?.kind)) {
      out.push({ ...base, kind: 'board', text: boardHistoryText(r.payload.kind, r.payload ?? {}, boardNames) });
    }
  }
  if (fieldChangeGroups.length > 0) {
    const enriched = await enrichFieldChangeGroups(recordId, fieldChangeGroups, null, viewer);
    for (let i = 0; i < fieldEntryIndices.length; i++) {
      const idx = fieldEntryIndices[i]!;
      out[idx] = { ...out[idx]!, changes: enriched[i]! };
    }
  }
  return nameReleaseChanges(out, (entry) => entry.kind === RELEASE_FEED_KIND, viewer);
}
