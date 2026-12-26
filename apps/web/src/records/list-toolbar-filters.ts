import type { RecordFull } from '../api';
import { assigneeNames, dueBucket, statusKeyOf } from './list-model';
import { ticketChannelOf } from './ticket-list';

/** Значения быстрых фильтров совпадают с тем, что показывают колонки. */
export interface ToolbarFilters {
  status: string;
  project: string;
  author: string;
  priority: string;
  tag: string;
  assignee: string;
  due: string;
  supportLine?: string;
  channel?: string;
}

export function toolbarFiltersActive(filters: ToolbarFilters): boolean {
  return Object.values(filters).some((value) => value !== undefined && value !== 'all');
}

export function matchesToolbarFilters(row: RecordFull, filters: ToolbarFilters): boolean {
  if (filters.status !== 'all' && statusKeyOf(row) !== filters.status) return false;
  if (filters.project !== 'all' && String(row.projectId ?? '') !== filters.project) return false;
  if (filters.author !== 'all' && String(row.authorId ?? '') !== filters.author) return false;
  if (filters.priority !== 'all' && String(row.data?.priority ?? '') !== filters.priority) return false;
  if (filters.tag !== 'all' && (!Array.isArray(row.data?.tags) || !row.data.tags.includes(filters.tag))) return false;
  if (filters.assignee !== 'all') {
    const shown = assigneeNames(row);
    if (filters.assignee === 'none') {
      if (shown.length) return false;
    } else if (filters.assignee.startsWith('name:')) {
      if (!shown.includes(filters.assignee.slice(5))) return false;
    } else if (!row.assignees.some((assignee) => assignee.id === Number(filters.assignee))) return false;
  }
  if (filters.due !== 'all') {
    const bucket = dueBucket(row.dueAt);
    if (filters.due === 'week' ? bucket !== 'today' && bucket !== 'week' : bucket !== filters.due) return false;
  }
  if (filters.supportLine && filters.supportLine !== 'all') {
    const rawLine = row.data?.support_line;
    const line = typeof rawLine === 'string' && rawLine.trim() ? rawLine.trim().toLowerCase() : 'l1';
    if (line !== filters.supportLine) return false;
  }
  if (filters.channel && filters.channel !== 'all') {
    const topChannel = (row as RecordFull & { channel?: unknown }).channel;
    const rowChannel = ticketChannelOf(row.data) ?? (topChannel != null ? ticketChannelOf({ channel: topChannel }) : null);
    if (rowChannel !== filters.channel) return false;
  }
  return true;
}
