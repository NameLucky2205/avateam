// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  dropOtherSectionsHash, dropSectionHash, isStandaloneRecordLink,
  prepareHeaderNavigation, readDeepLinkRecordId, readHash, readOpenRecordId, readRawHash, writeHash, writeHashKeys,
} from './view-hash';

/** Жучок №152: «&board=5» из «Разработки» оставался в адресе сделок. */
describe('ключи раздела в адресе', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    history.replaceState(null, '', '/');
  });

  it('уход из «Разработки» убирает доску, статью и вкладку, остальное остаётся', () => {
    history.replaceState(null, '', '/#view=type:deal&board=5&wiki=12&screen=reports&project=7&rec=7');
    dropSectionHash('dev');
    expect(readHash('board')).toBeNull();
    expect(readHash('wiki')).toBeNull();
    expect(readHash('screen')).toBeNull();
    expect(readHash('project')).toBeNull();
    expect(readHash('view')).toBe('type:deal');
    expect(readHash('rec')).toBe('7');
  });

  it('уход из настроек убирает подраздел', () => {
    history.replaceState(null, '', '/#view=overview&s=notifications');
    dropSectionHash('settings');
    expect(window.location.hash).toBe('#view=overview');
  });

  // Жучок №202: часть раздела «Шаблоны документов» (Договоры Word / Печатные формы) — тоже ключ настроек.
  it('уход из настроек убирает и выбранную часть шаблонов', () => {
    history.replaceState(null, '', '/#view=overview&s=documents&tpl=print');
    dropSectionHash('settings');
    expect(window.location.hash).toBe('#view=overview');
  });

  it('у раздела без своих ключей адрес не меняется', () => {
    history.replaceState(null, '', '/#view=type:task&board=5');
    dropSectionHash('');
    dropSectionHash('overview');
    expect(readHash('board')).toBe('5');
  });

  it('переход шапкой оставляет ключи только того раздела, куда идём', () => {
    history.replaceState(null, '', '/#view=mail&thread=abc&board=5&caldate=2026-10-20&cal=day');
    dropOtherSectionsHash('calendar');
    expect(window.location.hash).toBe('#view=mail&caldate=2026-10-20&cal=day');
  });

  it('сохраняет статью и пространство базы знаний отдельно от открытой статьи вики (#305)', () => {
    history.replaceState(null, '', '/#view=knowledge&space=wiki&article=42&wiki=3');
    dropOtherSectionsHash('knowledge');
    expect(window.location.hash).toBe('#view=knowledge&space=wiki&article=42');
    dropSectionHash('knowledge');
    expect(readHash('article')).toBeNull();
    expect(readHash('space')).toBeNull();
  });

  it('удаляет оба ключа документооборота при выходе, не затрагивая запись', () => {
    history.replaceState(null, '', '/#view=type:task&case=14&contracts=1&rec=89');
    dropSectionHash('documents');
    expect(window.location.hash).toBe('#view=type:task&rec=89');
  });

  it.each(['type:task', 'type:meeting'])('оставляет реестр в истории, открывает %s и возвращает шапкой на главную документов', async (section) => {
    const registry = '#view=documents&contracts=1';
    history.replaceState(null, '', '/' + registry);
    prepareHeaderNavigation(section);
    writeHash('view', section);
    expect(window.location.hash).toBe('#view=' + section);
    expect(readHash('contracts')).toBeNull();
    prepareHeaderNavigation('documents');
    writeHash('view', 'documents');
    expect(window.location.hash).toBe('#view=documents');
    history.back();
    await vi.waitFor(() => expect(window.location.hash).toBe('#view=' + section));
    history.back();
    await vi.waitFor(() => expect(window.location.hash).toBe(registry));
  });

  it('не восстанавливает реестр из старого адреса задач при явном переходе в документы', () => {
    history.replaceState(null, '', '/#view=type:task&contracts=1');
    prepareHeaderNavigation('documents');
    expect(window.location.hash).toBe('#view=documents');
  });

  it('даёт вернуться к обращениям и не добавляет дубль того же адреса', () => {
    history.replaceState(null, '', '/#view=type:ticket');
    const push = vi.spyOn(history, 'pushState');

    writeHash('view', 'knowledge', { push: true });
    writeHash('article', '42', { push: true });
    writeHash('article', '42', { push: true });

    expect(push.mock.calls.map(([, , url]) => url)).toEqual([
      '/#view=knowledge', '/#view=knowledge&article=42',
    ]);
  });
});

describe('#6: deep-link на запись через ?rec= и #rec=', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    history.replaceState(null, '', '/');
  });

  it('распознаёт самостоятельный ?rec=60903 без hash', () => {
    history.replaceState(null, '', '/?rec=60903');
    expect(readDeepLinkRecordId()).toBe(60903);
    expect(readOpenRecordId()).toBe(60903);
    expect(isStandaloneRecordLink()).toBe(true);
  });

  it('распознаёт самостоятельный #rec=60903 без view=', () => {
    history.replaceState(null, '', '/#rec=60903');
    expect(readDeepLinkRecordId()).toBe(60903);
    expect(readOpenRecordId()).toBe(60903);
    expect(isStandaloneRecordLink()).toBe(true);
  });

  it('распознаёт ?rec=60903 вместе с #view=dev как самостоятельный deep-link', () => {
    history.replaceState(null, '', '/?rec=60903#view=dev');
    expect(readDeepLinkRecordId()).toBe(60903);
    expect(isStandaloneRecordLink()).toBe(true);
  });

  it('не считает #view=type:deal&rec=7 самостоятельным deep-link — его открывает список рядом с собой', () => {
    history.replaceState(null, '', '/#view=type:deal&rec=7');
    expect(readDeepLinkRecordId()).toBe(7);
    expect(isStandaloneRecordLink()).toBe(false);
  });

  it('отбрасывает некорректные значения rec=', () => {
    for (const url of ['/?rec=abc', '/?rec=0', '/#rec=-5', '/#rec=12.5', '/#view=type:task']) {
      history.replaceState(null, '', url);
      expect(readDeepLinkRecordId()).toBeNull();
      expect(isStandaloneRecordLink()).toBe(false);
    }
  });
});

describe('несколько ключей одним шагом (GitLab #387)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    history.replaceState(null, '', '/');
  });

  it('пишет и убирает ключи вместе, с push — ровно один шаг истории', () => {
    history.replaceState(null, '', '/#view=dev&board=5&wiki=12');
    const push = vi.spyOn(history, 'pushState');
    writeHashKeys({ screen: 'reports', project: '7', wiki: null }, { push: true });
    expect(window.location.hash).toBe('#view=dev&board=5&screen=reports&project=7');
    expect(push).toHaveBeenCalledTimes(1);
    writeHashKeys({ screen: 'intake' });
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('кодирует разделители один раз и сохраняет исходную строку в readRawHash', () => {
    history.replaceState(null, '', '/#view=mail');
    writeHash('thread', 'A#&%20');
    expect(window.location.hash).toBe('#view=mail&thread=A%23%26%2520');
    expect(readHash('thread')).toBe('A#&%20');
    expect(readRawHash('thread')).toBe('A%23%26%2520');

    history.replaceState(null, '', '/#view=mail&thread=%ZZ');
    expect(readRawHash('thread')).toBe('%ZZ');
    expect(readHash('thread')).toBe('%ZZ');
  });
});
