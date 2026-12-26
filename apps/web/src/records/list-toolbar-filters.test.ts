import { describe, expect, it } from 'vitest';
import type { RecordFull } from '../api';
import { matchesToolbarFilters, toolbarFiltersActive, type ToolbarFilters } from './list-toolbar-filters';

const baseFilters = (patch: Partial<ToolbarFilters> = {}): ToolbarFilters => ({
  status: 'all',
  project: 'all',
  author: 'all',
  priority: 'all',
  tag: 'all',
  assignee: 'all',
  due: 'all',
  supportLine: 'all',
  channel: 'all',
  ...patch,
});

const row = (patch: Partial<RecordFull> & { channel?: string } = {}): RecordFull => ({
  id: 1,
  objectTypeId: 1,
  objectTypeKey: 'ticket',
  objectTypeName: 'Обращение',
  title: 'Тестовое обращение',
  statusId: 1,
  statusKey: 'new',
  statusName: 'Новое',
  statusColor: '#3d85c6',
  teamId: null,
  teamName: null,
  projectId: null,
  projectName: null,
  counterpartyId: null,
  counterpartyName: null,
  parentId: null,
  parentTitle: null,
  authorId: 1,
  authorName: 'Автор',
  authorLogin: 'author',
  startAt: null,
  dueAt: null,
  createdAt: '2026-12-14T10:00:00Z',
  updatedAt: '2026-12-14T10:00:00Z',
  deletedAt: null,
  assignees: [],
  data: {},
  ...patch,
} as RecordFull);

describe('toolbarFiltersActive и matchesToolbarFilters для обращений (Линия ТП и Канал)', () => {
  it('считает активными фильтры по линии ТП и каналу', () => {
    expect(toolbarFiltersActive(baseFilters())).toBe(false);
    expect(toolbarFiltersActive(baseFilters({ supportLine: 'l2' }))).toBe(true);
    expect(toolbarFiltersActive(baseFilters({ channel: 'telegram' }))).toBe(true);
  });

  it('фильтрует по линии ТП (отсутствующий support_line считается 1-й линией)', () => {
    const l1Default = row({ data: {} });
    const l1Explicit = row({ data: { support_line: 'l1' } });
    const l2 = row({ data: { support_line: 'l2' } });

    expect(matchesToolbarFilters(l1Default, baseFilters({ supportLine: 'l1' }))).toBe(true);
    expect(matchesToolbarFilters(l1Explicit, baseFilters({ supportLine: 'l1' }))).toBe(true);
    expect(matchesToolbarFilters(l2, baseFilters({ supportLine: 'l1' }))).toBe(false);

    expect(matchesToolbarFilters(l2, baseFilters({ supportLine: 'l2' }))).toBe(true);
    expect(matchesToolbarFilters(l1Default, baseFilters({ supportLine: 'l2' }))).toBe(false);
  });

  it('фильтрует по каналу из data.channelKey, data.channel и row.channel', () => {
    const mail = row({ data: { channel: 'E-mail' } });
    const tg = row({ data: { channelKey: 'telegram', channel: 'Telegram' } });
    const wa = row({ data: { channel: 'WhatsApp' } });
    const max = row({ data: { channel: 'MAX' } });
    const call = row({ channel: 'Звонок', data: {} });
    const unknown = row({ data: {} });

    expect(matchesToolbarFilters(mail, baseFilters({ channel: 'email' }))).toBe(true);
    expect(matchesToolbarFilters(tg, baseFilters({ channel: 'email' }))).toBe(false);
    expect(matchesToolbarFilters(tg, baseFilters({ channel: 'telegram' }))).toBe(true);
    expect(matchesToolbarFilters(wa, baseFilters({ channel: 'whatsapp' }))).toBe(true);
    expect(matchesToolbarFilters(max, baseFilters({ channel: 'max' }))).toBe(true);
    expect(matchesToolbarFilters(call, baseFilters({ channel: 'phone' }))).toBe(true);
    expect(matchesToolbarFilters(unknown, baseFilters({ channel: 'phone' }))).toBe(false);
  });
});
