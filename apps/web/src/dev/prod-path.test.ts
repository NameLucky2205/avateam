// «Путь до прода» в карточке задачи (GitLab #337): цепочка шагов из RecordGit.
import { describe, expect, it } from 'vitest';
import type { DeployScheme, GitDeliveryRef, RecordGit } from '../api';
import { hasNoCode, landedCount, prodPath, repoShort, spansRepos } from './prod-path';

const when = (iso: string | null) => (iso ? iso.slice(0, 10) : '');
const git = (over: Partial<RecordGit> = {}): RecordGit => ({ commits: [], mrs: [], branches: [], ...over });

describe('путь до прода', () => {
  it('у задачи без кода все четыре этапа на месте и стоят прочерком', () => {
    for (const empty of [null, git()]) {
      const steps = prodPath(empty, when);
      expect(steps.map((s) => s.key)).toEqual(['branch', 'mr', 'pipeline', 'env']);
      expect(steps.every((s) => s.value === '—' && s.tone === 'muted' && s.url === null)).toBe(true);
    }
  });

  it('идёт по порядку ветка → MR → конвейер → тест → прод, даже если сервер отдал прод первым', () => {
    const steps = prodPath(git({
      branches: [{ name: 'fix/AVA-61795-scorm', url: 'https://git/b', repo: 'r', at: '2026-12-10T10:00:00Z' }],
      mrs: [{ iid: 214, url: 'https://git/mr/214', title: 'SCORM 404', state: 'opened', targetBranch: 'main', repo: 'r', at: '2026-12-10T11:00:00Z' }],
      pipeline: { id: 7, status: 'success', ref: 'fix/AVA-61795-scorm', sha: 'abc', url: 'https://git/p/7', at: '2026-12-10T12:00:00Z' },
      deliveries: [
        { environment: 'production', stage: 'prod', sha: null, url: null, deployedAt: null, failedSha: null, failedAt: null, failedLast: false },
        { environment: 'saastest', stage: 'test', sha: 'abc', url: 'https://git/e/1', deployedAt: '2026-12-10T13:00:00Z', failedSha: null, failedAt: null, failedLast: false },
      ],
    }), when);
    expect(steps.map((s) => s.label)).toEqual(['ветка', 'MR !214', 'конвейер #7', 'test', 'prod']);
    expect(steps.map((s) => s.value)).toEqual(['fix/AVA-61795-scorm', 'на проверке', 'прошёл', 'выложено 2026-12-10', '—']);
    expect(steps.map((s) => s.tone)).toEqual(['info', 'info', 'good', 'info', 'muted']);
    expect(steps[1]).toMatchObject({ url: 'https://git/mr/214', title: 'SCORM 404 → main · r' });
    // Невыложенное окружение не ведёт по ссылке: открывать там нечего.
    expect(steps[4]?.url).toBeNull();
  });

  it('из нескольких MR и веток показывает самые свежие и говорит, что есть ещё', () => {
    const steps = prodPath(git({
      branches: [
        { name: 'old', url: 'u1', repo: 'r', at: '2026-12-01T00:00:00Z' },
        { name: 'new', url: 'u2', repo: 'r', at: '2026-12-09T00:00:00Z' },
      ],
      mrs: [
        { iid: 10, url: 'm10', title: 'первый', state: 'closed', targetBranch: null, repo: 'r', at: '2026-12-01T00:00:00Z' },
        { iid: 12, url: 'm12', title: 'второй', state: 'merged', targetBranch: 'main', repo: 'r', at: '2026-12-09T00:00:00Z' },
      ],
    }), when);
    expect(steps[0]).toMatchObject({ label: 'ветка · 2', value: 'new', url: 'u2' });
    expect(steps[1]).toMatchObject({ label: 'MR !12 · ещё 1', value: 'влит', tone: 'good' });
  });

  it('упавшая выкладка видна отдельной строкой и не стирает прежнюю удачную', () => {
    const [, , , prod] = prodPath(git({
      deliveries: [{
        environment: 'production', stage: 'prod', sha: 'aaa', url: 'e', deployedAt: '2026-12-08T00:00:00Z',
        failedSha: 'bbb', failedAt: '2026-12-10T00:00:00Z', failedLast: true,
      }],
    }), when);
    expect(prod).toMatchObject({ value: 'выложено 2026-12-08', tone: 'good', warn: 'выкладка не прошла · 2026-12-10' });
    expect(prod?.title).toContain('осталась прежняя версия');
  });

  it('окружение, где не прошла первая же выкладка, красное', () => {
    const env = prodPath(git({
      deliveries: [{
        environment: 'saastest', stage: 'test', sha: null, url: null, deployedAt: null,
        failedSha: 'bbb', failedAt: '2026-12-10T00:00:00Z', failedLast: true,
      }],
    }), when)[3];
    expect(env).toMatchObject({ value: '—', tone: 'bad', warn: 'выкладка не прошла · 2026-12-10' });
  });

  it('незнакомый статус пайплайна показывает как есть, а не прочерком', () => {
    const step = prodPath(git({ pipeline: { id: 1, status: 'scheduled', ref: 'main', sha: 'a', url: 'p', at: '2026-12-10T00:00:00Z' } }), when)[2];
    expect(step).toMatchObject({ value: 'scheduled', tone: 'muted' });
  });
});

describe('коммиты в основной ветке', () => {
  it('считает только дошедшие до основной ветки', () => {
    const commits = [
      { sha: 'a', url: null, title: '', author: null, landed: true },
      { sha: 'b', url: null, title: '', author: null, landed: false },
      { sha: 'c', url: null, title: '', author: null },
    ];
    expect(landedCount(git({ commits }))).toBe(1);
    expect(landedCount(null)).toBe(0);
  });
});

describe('несколько репозиториев у одной задачи', () => {
  const both = git({
    branches: [{ name: 'fix/AVA-1-api', url: 'b', repo: 'org/saas/saas_backend', at: '2026-12-09T00:00:00Z' }],
    mrs: [
      { iid: 40, url: 'm40', title: 'api', state: 'merged', targetBranch: 'main', repo: 'org/saas/saas_backend', at: '2026-12-09T00:00:00Z' },
      { iid: 77, url: 'm77', title: 'ui', state: 'opened', targetBranch: 'main', repo: 'org/saas/saas_frontend', at: '2026-12-10T00:00:00Z' },
    ],
  });

  it('шаги «ветка» и «MR» называют свой репозиторий коротким именем', () => {
    const steps = prodPath(both, when);
    expect(steps[0]?.label).toBe('ветка · saas_backend');
    expect(steps[1]?.label).toBe('MR !77 · saas_frontend · ещё 1');
    expect(steps[1]?.title).toContain('org/saas/saas_frontend');
  });

  it('у задачи одного репозитория имени в шаге нет', () => {
    const one = git({ mrs: [both.mrs[0]!], branches: both.branches });
    expect(spansRepos(one)).toBe(false);
    expect(prodPath(one, when).slice(0, 2).map((s) => s.label)).toEqual(['ветка', 'MR !40']);
  });

  it('второй репозиторий виден и по одному коммиту', () => {
    expect(spansRepos(git({ branches: both.branches, commits: [{ sha: 'a', url: null, title: '', author: null, repo: 'avateam/avateam' }] }))).toBe(true);
  });

  it('короткое имя — последний отрезок пути; пустое остаётся пустым', () => {
    expect(repoShort('org/saas/saas_backend')).toBe('saas_backend');
    expect(repoShort('avateam')).toBe('avateam');
    expect(repoShort(null)).toBe('');
  });
});

describe('задача без кода', () => {
  it('пусто — когда нет ни коммитов, ни веток, ни MR, ни конвейера, ни выкладок', () => {
    expect(hasNoCode(null)).toBe(true);
    expect(hasNoCode(git())).toBe(true);
    expect(hasNoCode(git({ pipeline: null, deliveries: [] }))).toBe(true);
  });
  it('одного коммита или одной выкладки хватает, чтобы подсказка ушла', () => {
    expect(hasNoCode(git({ commits: [{ sha: 'a', url: null, title: '', author: null }] }))).toBe(false);
    expect(hasNoCode(git({ deliveries: [{ environment: 'p', stage: 'prod', sha: null, url: null, deployedAt: null, failedSha: null, failedAt: null, failedLast: false }] }))).toBe(false);
  });
});

describe('цепочка по схеме выкладки проекта', () => {
  const stage = (id: number, name: string, kind: 'test' | 'prod', branch: string, environment: string) =>
    ({ id, name, kind, targets: [{ repoId: null, branch, environment }] });
  const TEST_PROD: DeployScheme = {
    enabled: true, reviewOn: 'merged',
    stages: [stage(1, 'Тест', 'test', 'test', 'stand-1'), stage(2, 'Прод', 'prod', 'main', 'production')],
  };
  const PROD_ONLY: DeployScheme = { enabled: true, reviewOn: 'merged', stages: [stage(3, 'Прод', 'prod', 'main', 'production')] };
  const delivery = (stageId: number | null, over: Partial<GitDeliveryRef> = {}): GitDeliveryRef => ({
    environment: 'e', stage: 'test', stageId, repo: 'g/api', sha: 'abc', url: 'u', deployedAt: '2026-12-10T00:00:00Z',
    failedSha: null, failedAt: null, failedLast: false, ...over,
  });
  const merged = { iid: 1, url: 'm', title: 't', state: 'merged' as const, targetBranch: 'main', repo: 'g/api', at: '2026-12-09T00:00:00Z' };
  const env = (g: RecordGit) => prodPath(g, when).slice(3).map((s) => [s.label, s.value]);

  it('проект с тестом: оба этапа видны сразу, непройденные — прочерком', () => {
    expect(env(git({ deployScheme: TEST_PROD }))).toEqual([['Тест', '—'], ['Прод', '—']]);
    expect(env(git({ deployScheme: TEST_PROD, deliveries: [delivery(1)] }))).toEqual([['Тест', 'выложено 2026-12-10'], ['Прод', '—']]);
    expect(prodPath(git({ deployScheme: TEST_PROD }), when)[3]?.title).toContain('ветка test → окружение stand-1');
  });

  it('проект «сразу в прод»: один этап, теста в цепочке нет', () => {
    expect(env(git({ deployScheme: PROD_ONLY }))).toEqual([['Прод', '—']]);
    expect(env(git({ deployScheme: PROD_ONLY, deliveries: [delivery(3, { stage: 'prod' })] }))).toEqual([['Прод', 'выложено 2026-12-10']]);
  });

  it('окружение не из схемы не пропадает и встаёт перед продом', () => {
    expect(env(git({ deployScheme: TEST_PROD, deliveries: [delivery(null, { environment: 'demo', stage: 'demo' })] })))
      .toEqual([['Тест', '—'], ['demo', 'выложено 2026-12-10'], ['Прод', '—']]);
  });

  it('два репозитория на одном этапе — один шаг, сбой любого виден', () => {
    const steps = prodPath(git({ deployScheme: TEST_PROD, deliveries: [
      delivery(1), delivery(1, { repo: 'g/ui', deployedAt: null, failedLast: true, failedAt: '2026-12-11T00:00:00Z' }),
    ] }), when);
    expect(steps.map((s) => s.key)).toEqual(['branch', 'mr', 'pipeline', 'stage-1', 'stage-2']);
    expect(steps[3]).toMatchObject({ value: 'выложено 2026-12-10', warn: 'выкладка не прошла · 2026-12-11' });
    expect(steps[3]?.title).toContain('ui: не выложено');
  });
});
