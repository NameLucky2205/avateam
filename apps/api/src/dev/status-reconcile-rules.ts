export interface ReconcileColumn { id: number; name: string; statusKey: string | null; stage: string; position: number }
export interface ReconcileRecord {
  id: number; title: string; columnId: number; typeKey: string;
  statusKey: string; statusName: string; active: boolean;
}
export interface ReconcileMove extends ReconcileRecord { targetColumnId: number | null; targetName: string }
export interface ReconcileNewColumn { name: string; statusKey: string; stage: string }

export function planColumnReconciliation(columns: readonly ReconcileColumn[], records: readonly ReconcileRecord[]): {
  moves: ReconcileMove[]; newColumns: ReconcileNewColumn[];
} {
  const ordered = [...columns].sort((a, b) => a.position - b.position || a.id - b.id);
  const newColumns = new Map<string, ReconcileNewColumn>();
  const moves: ReconcileMove[] = [];
  for (const record of records) {
    const current = columns.find((column) => column.id === record.columnId);
    if (!current || !record.statusKey || current.statusKey === record.statusKey) continue;
    const exact = ordered.find((column) => column.statusKey === record.statusKey);
    if (!exact && !record.active && ['done', 'cancelled'].includes(current.stage)) continue;
    const target = exact ?? (!record.active ? ordered.find((column) =>
      column.stage === (record.statusKey === 'cancelled' ? 'cancelled' : 'done'))
      ?? ordered.find((column) => ['done', 'cancelled'].includes(column.stage)) : undefined);
    if (target) {
      if (target.id !== current.id) moves.push({ ...record, targetColumnId: target.id, targetName: target.name });
      continue;
    }
    const stage = !record.active ? record.statusKey === 'cancelled' ? 'cancelled' : 'done'
      : record.statusKey === 'new' ? 'backlog' : record.statusKey === 'review' ? 'review'
        : record.statusKey.includes('wait') ? 'waiting' : 'active';
    const column = { name: record.statusName || record.statusKey, statusKey: record.statusKey, stage };
    newColumns.set(record.statusKey, column);
    moves.push({ ...record, targetColumnId: null, targetName: column.name });
  }
  return { moves, newColumns: [...newColumns.values()] };
}
