import { describe, expect, it } from 'vitest';
import type { ContactHistoryItem } from '../api';
import { feedChannels, feedEmployees, fileSizeLabel, filterFeed, groupFeedByDay, isLinkable, linkChip, linkHistoryLine, mailParticipants } from './contact-feed';

const action = (id: number, over: Partial<Extract<ContactHistoryItem, { kind: 'action' }>> = {}): ContactHistoryItem => ({
  kind: 'action', id, recordId: 1, recordTitle: 'ООО Ромашка', type: 'email', text: 'текст', channel: 'email',
  direction: 'in', createdAt: '2026-11-20T10:00:00+03:00', userId: 7, userName: 'Анна', ...over,
});
const record = (id: number): ContactHistoryItem => ({
  kind: 'record', id, title: 'Сделка', objectTypeKey: 'deal', statusName: null, createdAt: '2026-11-20T09:00:00+03:00', dueAt: null,
});

describe('лента общения контрагента', () => {
  const items = [
    action(1), action(2, { channel: 'telegram', type: 'message', userId: 8, userName: 'Борис' }),
    action(3, { userId: 8, userName: 'Борис' }), action(4, { channel: null, type: 'comment' }), record(5),
  ];

  it('каналы считаются только по общению и идут по убыванию числа событий', () => {
    expect(feedChannels(items)).toEqual([
      { key: 'email', label: 'Email', count: 2 },
      { key: 'telegram', label: 'Telegram', count: 1 },
    ]);
  });

  it('сотрудники собираются из писем, сообщений и звонков, по алфавиту', () => {
    expect(feedEmployees(items)).toEqual([
      { key: 7, label: 'Анна', count: 1 },
      { key: 8, label: 'Борис', count: 2 },
    ]);
  });

  it('«всё общение» скрывает записи и служебные события, «все события» показывает всё', () => {
    expect(filterFeed(items, { channel: 'talk', userId: null }).map(i => i.id)).toEqual([1, 2, 3]);
    expect(filterFeed(items, { channel: 'all', userId: null }).map(i => i.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it('фильтры по каналу и сотруднику складываются', () => {
    expect(filterFeed(items, { channel: 'email', userId: 8 }).map(i => i.id)).toEqual([3]);
    expect(filterFeed(items, { channel: 'all', userId: 8 }).map(i => i.id)).toEqual([2, 3]);
  });

  it('события одного дня собираются в группу с подписью дня', () => {
    const now = new Date('2026-11-21T12:00:00+03:00');
    const groups = groupFeedByDay([
      action(1, { createdAt: '2026-11-21T09:00:00+03:00' }), action(2, { createdAt: '2026-11-21T08:00:00+03:00' }),
      action(3, { createdAt: '2026-11-20T08:00:00+03:00' }), action(4, { createdAt: 'мусор' }),
    ], now);
    expect(groups.map(g => [g.label, g.items.map(i => i.id)])).toEqual([
      ['Сегодня', [1, 2]], ['Вчера', [3]], ['Дата неизвестна', [4]],
    ]);
  });

  it('участники письма показываются с именами, размер файла — по-русски', () => {
    expect(mailParticipants({ fromName: 'Клиент', fromEmail: 'c@x.ru', to: [{ name: null, email: 'a@y.ru' }], cc: [] }))
      .toEqual({ from: 'Клиент <c@x.ru>', to: 'a@y.ru', cc: '' });
    expect([fileSizeLabel(null), fileSizeLabel(512), fileSizeLabel(2048), fileSizeLabel(1572864)]).toEqual(['', '512 Б', '2 КБ', '1,5 МБ']);
  });

  const link = { state: 'linked' as const, rule: 'auto' as const, recordId: 5, recordTitle: 'Д-12', recordTypeKey: 'contract', hidden: false, decidedById: null, decidedByName: null, decidedAt: '2026-11-20T10:00:00Z' };

  it('метка привязки: договор, «уточнить», «привязать» и недоступная запись', () => {
    expect(linkChip(link)).toMatchObject({ label: 'Договор: Д-12', action: 'изменить' });
    expect(linkChip({ ...link, recordTypeKey: 'deal', recordTitle: '' }).label).toBe('Сделка: без названия');
    expect(linkChip({ ...link, state: 'unclear', recordId: null, recordTitle: null }).action).toBe('уточнить');
    expect(linkChip(null).action).toBe('привязать');
    expect(linkChip({ ...link, recordId: null, hidden: true })).toMatchObject({ label: '', action: 'привязано к недоступной вам записи' });
    expect(linkChip({ ...link, rule: 'manual', decidedByName: 'Анна' }).hint).toContain('привязал(а) Анна');
  });

  it('история привязки читается: кто, откуда и куда', () => {
    const base = { fromTitle: null, toTitle: null, decidedByName: null, decidedAt: '2026-11-20T10:00:00Z' };
    expect(linkHistoryLine({ ...base, state: 'unclear', rule: 'auto' })).toBe('правило: кандидатов несколько — «уточнить»');
    expect(linkHistoryLine({ ...base, state: 'linked', rule: 'auto', toTitle: 'Д-12' })).toBe('правило: привязано к «Д-12»');
    expect(linkHistoryLine({ ...base, state: 'linked', rule: 'manual', fromTitle: 'Д-12', toTitle: 'Д-13', decidedByName: 'Анна' })).toBe('Анна: с «Д-12» на «Д-13»');
    expect(linkHistoryLine({ ...base, state: 'unclear', rule: 'manual', fromTitle: 'Д-13', decidedByName: 'Анна' })).toBe('Анна: привязка снята с «Д-13»');
    expect(linkHistoryLine({ ...base, state: 'linked', rule: 'manual', decidedByName: 'Анна' })).toBe('Анна: привязано к недоступной вам записи');
  });

  it('привязка бывает только у общения: у комментария и записи её нет', () => {
    expect(isLinkable(action(1, { link: null }))).toBe(true);
    expect(isLinkable(action(2))).toBe(false);
    expect(isLinkable(record(3))).toBe(false);
  });
});
