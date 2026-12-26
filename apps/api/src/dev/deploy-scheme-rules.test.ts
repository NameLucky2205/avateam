// Правила схемы выкладки (GitLab #383): без базы. Путь по событиям — src/__tests__/deploy-scheme.test.ts.
import { describe, expect, it } from 'vitest';
import {
  columnIsPast, commitStatusByScheme, landingsOf, mrStatusByScheme, normalizeDeployScheme, reviewOnDeploy, stageIndexByEnvironment,
  type BranchPush, type DeploySchemeInput,
} from './deploy-scheme-rules.js';

const BACK = 1;
const FRONT = 2;
/** Продукт с тестом: у фронта своя тестовая ветка и своё окружение. */
const withTest = (reviewOn: DeploySchemeInput['reviewOn'] = 'merged'): DeploySchemeInput => ({
  enabled: true, reviewOn,
  stages: [
    { id: 1, name: 'Тест', kind: 'test', targets: [
      { repoId: null, branch: 'test', environment: 'staging' },
      { repoId: FRONT, branch: 'dev', environment: 'development/front' },
    ] },
    { id: 2, name: 'Прод', kind: 'prod', targets: [{ repoId: null, branch: 'main', environment: 'production' }] },
  ],
});
/** Сразу в прод: один этап из main. */
const prodOnly = (reviewOn: DeploySchemeInput['reviewOn'] = 'merged'): DeploySchemeInput => ({
  enabled: true, reviewOn,
  stages: [{ id: 3, name: 'Прод', kind: 'prod', targets: [{ repoId: null, branch: 'main', environment: 'production' }] }],
});

describe('статус по схеме', () => {
  it('проект с тестом: «На проверке» — влит в ветку этапа, а не в любую', () => {
    const s = withTest();
    expect(mrStatusByScheme(s, BACK, 'draft', 'test')).toBe('in_progress');
    expect(mrStatusByScheme(s, BACK, 'opened', 'test')).toBe('in_progress');
    expect(mrStatusByScheme(s, BACK, 'merged', 'feature/big')).toBe('in_progress');
    expect(mrStatusByScheme(s, BACK, 'merged', 'test')).toBe('review');
    expect(mrStatusByScheme(s, BACK, 'merged', 'main')).toBe('review');
    expect(mrStatusByScheme(s, BACK, 'closed', 'test')).toBeNull();
  });

  it('у репозитория со своей веткой общая ветка этапа не считается', () => {
    expect(mrStatusByScheme(withTest(), FRONT, 'merged', 'dev')).toBe('review');
    expect(mrStatusByScheme(withTest(), FRONT, 'merged', 'test')).toBe('in_progress');
    expect(stageIndexByEnvironment(withTest(), FRONT, 'Development/Front')).toBe(0);
    expect(stageIndexByEnvironment(withTest(), FRONT, 'staging')).toBe(-1);
  });

  it('сразу в прод: «На проверке» — влит в main', () => {
    expect(mrStatusByScheme(prodOnly(), BACK, 'merged', 'main')).toBe('review');
    expect(mrStatusByScheme(prodOnly(), BACK, 'merged', 'test')).toBe('in_progress');
  });

  it('правило «MR открыт» ведёт себя как проект без схемы', () => {
    expect(mrStatusByScheme(withTest('opened'), BACK, 'opened', 'test')).toBe('review');
    expect(mrStatusByScheme(withTest('opened'), BACK, 'merged', 'куда угодно')).toBe('review');
    expect(commitStatusByScheme(withTest('opened'), BACK, 'feature/x')).toBe('review');
  });

  it('правило «выложен»: слияние не двигает, выкладка на любой этап — двигает', () => {
    const s = withTest('deployed');
    expect(mrStatusByScheme(s, BACK, 'merged', 'test')).toBe('in_progress');
    expect(commitStatusByScheme(s, BACK, 'test')).toBe('in_progress');
    expect(reviewOnDeploy(s, BACK, 'staging')).toBe(true);
    expect(reviewOnDeploy(s, BACK, 'demo')).toBe(false);
    expect(reviewOnDeploy(withTest('merged'), BACK, 'staging')).toBe(false);
  });

  it('«Готово» схема не ставит ни при каком событии', () => {
    for (const on of ['opened', 'merged', 'deployed'] as const) {
      for (const s of [withTest(on), prodOnly(on)]) {
        for (const state of ['draft', 'opened', 'merged', 'closed'] as const) {
          expect(mrStatusByScheme(s, BACK, state, 'main')).not.toBe('done');
        }
        expect(commitStatusByScheme(s, BACK, 'main')).not.toBe('done');
      }
    }
  });
});

describe('проверка схемы', () => {
  const stage = (over: Record<string, unknown> = {}) => ({
    name: 'Прод', kind: 'prod', targets: [{ repoId: null, branch: 'main', environment: 'production' }], ...over,
  });

  it('приводит к виду: пробелы, правило по умолчанию, новый этап без номера', () => {
    expect(normalizeDeployScheme({ stages: [stage({ name: ' Прод ' })] })).toEqual({
      enabled: true, reviewOn: 'merged', stages: [{ id: null, ...stage() }],
    });
  });

  it('выключенную схему можно хранить и пустой, действующей нужен этап', () => {
    expect(normalizeDeployScheme({ enabled: false, stages: [] }).stages).toEqual([]);
    expect(() => normalizeDeployScheme({ stages: [] })).toThrow('хотя бы один этап');
  });

  it('говорит, что поправить', () => {
    const bad = (stages: unknown[], rest = {}) => () => normalizeDeployScheme({ stages, ...rest });
    expect(bad([stage({ name: '' })])).toThrow('название');
    expect(bad([stage({ kind: 'dev' })])).toThrow('неизвестный вид');
    expect(bad([stage({ targets: [] })])).toThrow('ветку и окружение');
    expect(bad([stage({ targets: [{ branch: '', environment: 'x' }] })])).toThrow('ветка');
    expect(bad([stage(), stage({ name: 'Тест', kind: 'test', targets: [{ branch: 'test', environment: 't' }] })])).toThrow('последний');
    expect(bad([stage({ name: 'Тест', kind: 'test' }), stage()])).toThrow('у двух этапов');
    expect(bad([stage({ targets: [{ branch: 'a', environment: 'x' }, { branch: 'b', environment: 'y' }] })])).toThrow('дважды');
    expect(bad([stage()], { reviewOn: 'done' })).toThrow('правило');
  });
});

describe('каким push-ем коммит приехал в ветку этапа', () => {
  const p = (id: number, after: string, ...shas: string[]): BranchPush => ({ id, after, shas });
  const on = (branches: Record<string, BranchPush[]>) => new Map(Object.entries(branches));

  it('первый push с коммитом, не позже границы', () => {
    const l = landingsOf('main', on({ main: [p(1, 'b', 'a', 'b'), p(5, 'c', 'b', 'c')] }), [], 4);
    expect([...l]).toEqual([['a', 1], ['b', 1]]);
  });

  it('слияние теста в прод приносит и то, чего нет в обрезанном списке коммитов', () => {
    const test = [p(1, 'm1', 'f1', 'm1'), p(2, 'm2', 'f2', 'm2'), p(9, 'm3', 'f3', 'm3')];
    // В push-е прода — только последние коммиты: голова теста m2 и само слияние.
    const l = landingsOf('main', on({ main: [p(5, 'rel', 'm2', 'rel')], test }));
    expect(l.get('f1')).toBe(5);
    expect(l.get('f2')).toBe(5);
    expect(l.has('f3')).toBe(false); // приехал на тест уже после выпуска
  });

  it('правка влита в прод мимо теста — остальной тест в прод не записывается', () => {
    const l = landingsOf('main', on({ main: [p(5, 'h2', 'f2', 'h2')], test: [p(1, 'm1', 'f1', 'm1'), p(2, 'm2', 'f2', 'm2')] }));
    expect(l.get('f2')).toBe(5);
    expect(l.has('f1')).toBe(false);
  });

  it('тестовую ветку сбросили на прод — её прежние коммиты в прод не попадают', () => {
    const l = landingsOf('main', on({ main: [p(3, 'x', 'x')], test: [p(1, 'm1', 'f1', 'm1'), p(4, 'x')] }));
    expect(l.has('f1')).toBe(false);
  });

  it('цепочка: ветка задачи → предпрод → прод', () => {
    const l = landingsOf('main', on({ main: [p(7, 'r', 's', 'r')], pre: [p(5, 's', 'm', 's')], dev: [p(1, 'm', 'f', 'm')] }));
    expect(l.get('f')).toBe(7);
  });

  it('выпуск через ветку, которой нет в схеме: голову исходной ветки называет сам MR', () => {
    const dev = [p(1, 'h1', 'a', 'h1'), p(2, 'h2', 'b', 'h2')];
    const l = landingsOf('main', on({ main: [p(5, 'rel', 'rel')], dev }), [{ mergeSha: 'rel', headSha: 'h2' }]);
    expect([l.get('a'), l.get('b'), l.get('h2')]).toEqual([5, 5, 5]);
  });

  it('ветку с тем же именем создали заново — прошлая её жизнь не в счёт', () => {
    const feat = [p(1, 'old', 'x', 'old'), { ...p(3, 'new', 'y', 'new'), created: true }];
    const l = landingsOf('main', on({ main: [p(5, 'rel', 'new', 'rel')], feat }));
    expect(l.get('y')).toBe(5);
    expect(l.has('x')).toBe(false);
  });
});

describe('значение колонки', () => {
  it('колонка дальше статуса — решение человека; та же или раньше — нет', () => {
    expect(columnIsPast('review', 'in_progress')).toBe(true);
    expect(columnIsPast('done', 'review')).toBe(true);
    expect(columnIsPast('review', 'review')).toBe(false);
    expect(columnIsPast('waiting', 'in_progress')).toBe(false);
    expect(columnIsPast('backlog', 'in_progress')).toBe(false);
    expect(columnIsPast(null, 'review')).toBe(false);
  });
});
