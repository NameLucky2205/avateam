// Код задачи на доске (GitLab #166): бейджи MR, пайплайна, выкладки и фильтры.
import { describe, expect, it } from 'vitest';
import {
  boardProjectKey, branchNameFor, gitBadges, matchesGitFilter, pipelineTone, rememberBoardKeys, taskKey,
} from './board-git';
import { boardCardKey } from './board-cards';

const card = (git?: Parameters<typeof gitBadges>[0]) => ({ git });

describe('gitBadges', () => {
  it('без связей с кодом — пусто', () => {
    expect(gitBadges(undefined)).toEqual([]);
  });
  it('MR, красный пайплайн, prod; упавшая выкладка — отдельным бейджем «Сбой выкладки» (#355)', () => {
    const b = gitBadges({ mr: 'opened', pipeline: 'failed', stages: ['prod'], deployFailed: true });
    expect(b.map((x) => x.key)).toEqual(['mr', 'pipeline', 'stage-prod', 'deploy-failed']);
    expect(b.find((x) => x.key === 'pipeline')).toMatchObject({ tone: 'bad' });
    expect(b.find((x) => x.key === 'mr')).toMatchObject({ label: 'MR' });
    expect(b.find((x) => x.key === 'deploy-failed')).toMatchObject({ label: 'Сбой выкладки', tone: 'bad' });
  });
  it('влитый MR и зелёный пайплайн без сбоя выкладки', () => {
    const b = gitBadges({ mr: 'merged', pipeline: 'success', stages: [], deployFailed: false });
    expect(b.find((x) => x.key === 'mr')).toMatchObject({ label: 'MR влит', tone: 'good' });
    expect(b.find((x) => x.key === 'pipeline')).toMatchObject({ tone: 'good' });
    expect(b.find((x) => x.key === 'deploy-failed')).toBeUndefined();
  });
});

describe('pipelineTone', () => {
  it('упал — красный, прошёл — зелёный, идёт — жёлтый', () => {
    expect(pipelineTone('failed')).toBe('bad');
    expect(pipelineTone('success')).toBe('good');
    expect(pipelineTone('running')).toBe('wait');
    expect(pipelineTone('pending')).toBe('wait');
    expect(pipelineTone('canceled')).toBe('muted');
  });
});

describe('matchesGitFilter', () => {
  it('все — без отбора; упавший пайплайн; на тесте; на проде; с MR', () => {
    const failed = card({ mr: null, pipeline: 'failed', stages: [], deployFailed: false });
    const prod = card({ mr: 'merged', pipeline: 'success', stages: ['prod'], deployFailed: false });
    const test = card({ mr: 'opened', pipeline: null, stages: ['test'], deployFailed: false });
    const none = card(undefined);
    expect([failed, prod, test, none].filter((c) => matchesGitFilter(c, 'all'))).toHaveLength(4);
    expect([failed, prod, test, none].filter((c) => matchesGitFilter(c, 'pipeline-failed'))).toEqual([failed]);
    expect([failed, prod, test, none].filter((c) => matchesGitFilter(c, 'on-prod'))).toEqual([prod]);
    expect([failed, prod, test, none].filter((c) => matchesGitFilter(c, 'on-test'))).toEqual([test]);
    expect([failed, prod, test, none].filter((c) => matchesGitFilter(c, 'has-mr'))).toEqual([prod, test]);
  });
});

describe('ключ задачи и имя ветки', () => {
  it('AVA-<номер> и ветка из названия', () => {
    expect(taskKey(60408)).toBe('AVA-60408');
    expect(branchNameFor(60408, 'Панель «Разработка» в карточке')).toBe('feature/AVA-60408');
    expect(branchNameFor(60408, 'Fix git panel: badges & filters')).toBe('feature/AVA-60408-fix-git-panel-badges-filters');
  });
});

describe('ключ проекта в ключе задачи (GitLab #372)', () => {
  it('с ключом проекта меняются только буквы; без ключа и с негодным — общий AVA', () => {
    expect(taskKey(60408, 'KZ')).toBe('KZ-60408');
    expect(taskKey(60408, null)).toBe('AVA-60408');
    expect(taskKey(60408, undefined)).toBe('AVA-60408');
    expect(taskKey(60408, 'не ключ')).toBe('AVA-60408');
  });

  it('имя ветки и номер на карточке берут ключ проекта', () => {
    expect(branchNameFor(60408, 'Fix login', 'KZ')).toBe('feature/KZ-60408-fix-login');
    expect(boardCardKey(null, 60408, 'KZ')).toBe('KZ-60408');
    expect(boardCardKey(17, 60408, 'KZ')).toBe('KZ-60408 · #17');
    expect(boardCardKey(17, 60408)).toBe('AVA-60408 · #17');
  });

  it('списки с разных досок узнают ключ по доске; снятый ключ забывается', () => {
    rememberBoardKeys([{ id: 1, projectTaskKey: 'KZ' }, { id: 2, projectTaskKey: null }, { id: 3 }]);
    expect(boardProjectKey(1)).toBe('KZ');
    expect(boardProjectKey(2)).toBeNull();
    expect(boardProjectKey(3)).toBeNull();
    expect(boardProjectKey(null)).toBeNull();
    rememberBoardKeys([{ id: 1, projectTaskKey: null }]);
    expect(boardProjectKey(1)).toBeNull();
  });
});
