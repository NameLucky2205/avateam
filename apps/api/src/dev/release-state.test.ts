// Основание для «Готово» и «код ещё не на проде» (GitLab #384): без базы. Путь по событиям —
// src/__tests__/status-by-code.test.ts.
import { describe, expect, it } from 'vitest';
import { formatEarlyCloseText } from './early-close.js';
import { releaseStateOf, type CodeDelivery, type CodeLink } from './release-state.js';
import { isStaleMr } from './status-by-code.js';
import type { DeployScheme } from './deploy-scheme-rules.js';

const PROD = { id: 2, name: 'Прод', kind: 'prod' as const, targets: [{ repoId: null, branch: 'main', environment: 'production' }] };
const TEST = { id: 1, name: 'Тест', kind: 'test' as const, targets: [{ repoId: null, branch: 'test', environment: 'stand' }] };
const twoStages: DeployScheme = { enabled: true, reviewOn: 'merged', stages: [TEST, PROD] };
const prodOnly: DeployScheme = { enabled: true, reviewOn: 'merged', stages: [PROD] };

const at = (h: number): Date => new Date(Date.UTC(2026, 11, 13, h));
const link = (id: number, over: Partial<CodeLink> = {}): CodeLink => ({
  id, repoId: 1, kind: 'mr', state: 'merged', resolving: true, createdAt: at(id), ...over,
});
const commit = (id: number, over: Partial<CodeLink> = {}): CodeLink => link(id, { kind: 'commit', state: null, ...over });
const on = (environment: string, linkIds: number[] | null, over: Partial<CodeDelivery> = {}): CodeDelivery => ({
  repoId: 1, environment, deployedAt: at(12), failedAt: null, linkIds, rolledBack: false, ...over,
});

describe('код задачи на последнем этапе', () => {
  it('сразу в прод и через тест: основание появляется только после прода', () => {
    expect(releaseStateOf(prodOnly, [link(1)], [on('production', [1])])).toEqual({
      stage: 'Прод', kind: 'prod', live: true, ready: true, since: at(12).toISOString(), reached: null,
    });
    expect(releaseStateOf(twoStages, [link(1)], [on('stand', [1])])).toMatchObject({ live: false, ready: false, since: null, reached: 'Тест' });
    expect(releaseStateOf(twoStages, [link(1)], [])).toMatchObject({ live: false, reached: null });
  });

  it('нет кода — нет ни основания, ни предупреждения; закрытый без слияния MR кодом не считается', () => {
    expect(releaseStateOf(prodOnly, [], [])).toBeNull();
    expect(releaseStateOf(prodOnly, [link(1, { state: 'closed' })], [])).toBeNull();
    expect(releaseStateOf(prodOnly, [link(1, { kind: 'branch', state: null })], [])).toMatchObject({ live: false });
  });

  it('второй MR влили после выкладки или ещё не влили — код не весь', () => {
    const prod = [on('production', [1])];
    expect(releaseStateOf(prodOnly, [link(1), link(2)], prod)?.live).toBe(false);
    expect(releaseStateOf(prodOnly, [link(1), link(2, { state: 'opened' })], prod)?.live).toBe(false);
    expect(releaseStateOf(prodOnly, [link(1), link(2, { state: 'closed' })], prod)?.live).toBe(true);
  });

  it('простое упоминание: код на проде, но работа не объявлена законченной', () => {
    expect(releaseStateOf(prodOnly, [commit(1, { resolving: false })], [on('production', [1])])).toMatchObject({ live: true, ready: false });
  });

  it('хеши, оставшиеся от rebase, не мешают; новый коммит после выкладки — мешает', () => {
    const prod = [on('production', [2, 3])];
    expect(releaseStateOf(prodOnly, [commit(1), commit(2), link(3)], prod)?.live).toBe(true);
    expect(releaseStateOf(prodOnly, [commit(1), commit(2), link(3), commit(4)], prod)?.live).toBe(false);
  });

  it('доработка на тесте ещё не на проде — старый код на проде основанием не служит', () => {
    const links = [commit(1), commit(2), commit(3, { createdAt: at(1) })];
    expect(releaseStateOf(twoStages, links, [on('stand', [1, 2, 3]), on('production', [1, 2])])?.live).toBe(false);
  });

  it('два репозитория: ждём оба; время — когда доехал последний', () => {
    const links = [link(1), link(2, { repoId: 2 })];
    expect(releaseStateOf(prodOnly, links, [on('production', [1])])?.live).toBe(false);
    expect(releaseStateOf(prodOnly, links, [on('production', [1]), on('production', [2], { repoId: 2, deployedAt: at(15) })]))
      .toMatchObject({ live: true, since: at(15).toISOString() });
  });

  it('сбой новой выкладки и откат на старую версию снимают основание', () => {
    expect(releaseStateOf(prodOnly, [link(1)], [on('production', [1], { failedAt: at(13) })])?.live).toBe(false);
    expect(releaseStateOf(prodOnly, [link(1)], [on('production', [1], { rolledBack: true })])?.live).toBe(false);
  });

  it('выкладка старше миграции: состав неизвестен, верим времени', () => {
    expect(releaseStateOf(prodOnly, [link(1)], [on('production', null)])?.live).toBe(true);
    expect(releaseStateOf(prodOnly, [link(1), link(14)], [on('production', null)])?.live).toBe(false);
  });

  it('выкладка без состава: место в журнале событий важнее времени связи', () => {
    const prod = [on('production', null, { pushEventId: 100 })];
    // О слиянии узнали позже, чем прошла выкладка, но приехало оно с ней.
    expect(releaseStateOf(prodOnly, [link(14, { landedEventId: 100 })], prod)?.live).toBe(true);
    // MR открыли до выкладки, а влили после: время связи раньше, кода на проде нет.
    expect(releaseStateOf(prodOnly, [link(1, { landedEventId: 90 }), link(2, { landedEventId: 101 })], prod)?.live).toBe(false);
    // Отметки или push-а нет — остаётся время.
    expect(releaseStateOf(prodOnly, [link(1, { landedEventId: 90 })], [on('production', null, { pushEventId: 0 })])?.live).toBe(true);
    expect(releaseStateOf(prodOnly, [link(1, { landedEventId: null })], prod)?.live).toBe(true);
    expect(releaseStateOf(prodOnly, [link(14, { landedEventId: null })], prod)?.live).toBe(false);
  });
});

describe('запоздавшее событие MR', () => {
  const seen = (state: string, time: string | null = null) => [{ state, at: time }];
  it('влитый MR не открывается заново, переоткрытый — открывается', () => {
    expect(isStaleMr({ state: 'opened' }, seen('merged'))).toBe(true);
    expect(isStaleMr({ state: 'merged' }, seen('merged'))).toBe(false);
    expect(isStaleMr({ state: 'merged' }, seen('closed', '2026-12-13 11:00:00 UTC'))).toBe(false);
    expect(isStaleMr({ state: 'opened', at: '2026-12-13 10:00:00 UTC' }, seen('closed', '2026-12-13 11:00:00 UTC'))).toBe(true);
    expect(isStaleMr({ state: 'opened', at: '2026-12-13 12:00:00 UTC' }, seen('closed', '2026-12-13 11:00:00 UTC'))).toBe(false);
    expect(isStaleMr({ state: 'opened' }, seen('closed'))).toBe(false);
  });
});

describe('строка в ленте', () => {
  it('говорит, докуда дошёл код', () => {
    expect(formatEarlyCloseText({ stage: 'Прод', kind: 'prod', reached: 'Тест' })).toBe('закрыта, когда код ещё не на проде (дошёл до «Тест»)');
    expect(formatEarlyCloseText({ stage: 'Стенд', kind: 'test', reached: null })).toBe('закрыта, когда код ещё не на этапе «Стенд»');
  });
});
