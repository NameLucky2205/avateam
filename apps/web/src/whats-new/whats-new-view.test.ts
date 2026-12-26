import { describe, expect, it } from 'vitest';
import type { WhatsNewEntry } from '../api';
import { countLine, groupBySection, headline, pageReleases } from './whats-new-view';

const e = (slug: string, section: string, kind: 'new' | 'fix'): WhatsNewEntry =>
  ({ slug, section, kind, text: slug, deployedAt: '2026-11-22T10:00:00Z', version: '0.0.5' });

describe('окно «Что нового»: разделы', () => {
  it('разделы — в порядке продукта, внутри — сначала новое, потом исправленное', () => {
    const groups = groupBySection([
      e('fix-mail', 'Почта', 'fix'), e('task', 'Задачи и проекты', 'new'),
      e('new-mail', 'Почта', 'new'), e('common', 'Общее', 'fix'),
    ]);
    expect(groups.map((g) => g.section)).toEqual(['Почта', 'Задачи и проекты', 'Общее']);
    expect(groups[0]).toMatchObject({ added: [{ slug: 'new-mail' }], fixed: [{ slug: 'fix-mail' }] });
  });

  it('незнакомый раздел (новее интерфейса) не теряется — в конце', () => {
    expect(groupBySection([e('x', 'Склад', 'new'), e('m', 'Почта', 'new')]).map((g) => g.section))
      .toEqual(['Почта', 'Склад']);
  });

  it('сколько всего — по-русски, с числами', () => {
    expect(countLine([e('a', 'Почта', 'new')])).toBe('1 новинка');
    expect(countLine([e('a', 'Почта', 'new'), e('b', 'Почта', 'new'), e('c', 'Почта', 'fix')])).toBe('2 новинки и 1 исправление');
    expect(countLine([...Array(5)].map((_, i) => e(`f${i}`, 'Почта', 'fix')))).toBe('5 исправлений');
    expect(countLine([...Array(11)].map((_, i) => e(`n${i}`, 'Почта', 'new')))).toBe('11 новинок');
  });

  it('«О программе»: новые версии сверху по номеру, пустые не показываются, текущая помечена', () => {
    const r = (version: string, releasedAt: string, n: number) =>
      ({ version, releasedAt, entries: [...Array(n)].map((_, i) => e(`${version}-${i}`, 'Почта', 'new')) });
    const pages = pageReleases({
      current: { version: '0.0.10', releasedAt: '2026-12-01T00:00:00Z' },
      releases: [r('0.0.9', '2026-11-28T00:00:00Z', 1), r('0.0.10', '2026-12-01T00:00:00Z', 2),
        r('0.0.4', '2026-12-02T00:00:00Z', 3), r('0.0.3', '2026-09-01T00:00:00Z', 0)],
    });
    expect(pages.map((p) => p.version)).toEqual(['0.0.10', '0.0.9', '0.0.4']);
    expect(pages.map((p) => p.current)).toEqual([true, false, false]);
  });

  it('заголовок: вышла версия или обновление текущей', () => {
    const current = { version: '0.0.5', releasedAt: '2026-11-22T10:00:00Z' };
    expect(headline({ current, newReleases: [current] })).toBe('Вышла версия 0.0.5');
    expect(headline({ current, newReleases: [current, { version: '0.0.4', releasedAt: '2026-10-10T00:00:00Z' }] }))
      .toBe('Вышли версии 0.0.4 и 0.0.5');
    expect(headline({ current, newReleases: [] })).toBe('Обновление версии 0.0.5');
    expect(headline({ current: null, newReleases: [] })).toBe('Обновление');
  });
});
