// Ответ «Кода и выкладки» для тестов и снимков экрана (GitLab #394). Данные вымышленные.
import type { CodeDeployment, CodeMr, CodePath } from '../api/dev-code';
import { t } from '@/i18n';

export const NOW = Date.UTC(2026, 11, 13, 12);
export const ago = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();
const G = 'https://git.example.com/team/app/-';

export const deployment = (over: Partial<CodeDeployment> = {}): CodeDeployment => ({
  id: 1, repoId: 1, environment: 'production', stageId: 12, status: 'success', ref: 'v3.4.2', sha: 'a1b2c3d4e5',
  url: `${G}/commit/a1b2c3d4e5`, at: ago(30), rollback: false, taskIds: [], ...over,
});
export const request = (over: Partial<CodeMr> = {}): CodeMr => ({
  repoId: 1, iid: 214, url: `${G}/merge_requests/214`, title: t('Фильтр по городу в списке учеников'), state: 'opened', source: 'feature/city-filter', target: 'test',
  taskIds: [101], orphan: false, author: t('Анна Орлова'), reviewers: [t('Пётр Ильин')], since: ago(5), release: false,
  head: { url: `${G}/commit/214aaaa`, title: t('фильтр') }, build: { status: 'success', url: `${G}/pipelines/1` }, ...over,
});

export function codePath(over: Partial<CodePath> = {}): CodePath {
  return {
    projectId: 7, name: t('Учебный портал'), taskKey: 'EDU', codeMode: 'gitlab', externalUrl: '',
    repos: [{ id: 1, name: 'team/app', url: 'https://git.example.com/team/app', defaultBranch: 'main' }],
    scheme: 'on', schemeProduct: null, canManage: true,
    tasks: [
      { id: 101, title: t('Фильтр по городу в списке учеников'), taskKey: 'EDU', statusKey: 'review', statusName: t('На проверке'), open: true, blockers: 0 },
      { id: 102, title: t('Напоминание о незаконченном курсе приходит дважды'), taskKey: 'EDU', statusKey: 'in_progress', statusName: t('В работе'), open: true, blockers: 1 },
      { id: 103, title: t('Сертификат с QR-кодом'), taskKey: 'EDU', statusKey: 'review', statusName: t('На проверке'), open: true, blockers: 0 },
    ],
    branches: { total: 2, items: [
      { repoId: 1, name: 'fix/old-import', url: `${G}/tree/fix/old-import`, author: t('Пётр Ильин'), commits: 1, moreCommits: false, since: ago(400), lastPushAt: ago(300),
        taskIds: [], orphan: true, head: { url: `${G}/commit/1111111`, title: t('импорт') } },
      { repoId: 1, name: 'feature/EDU-102-double-reminder', url: `${G}/tree/feature/x`, author: t('Анна Орлова'), commits: 4, moreCommits: false, since: ago(60), lastPushAt: ago(3),
        taskIds: [102], orphan: false, head: null },
    ] },
    mrs: { total: 3, items: [
      request({ iid: 209, title: t('Выгрузка отчёта для отдела кадров'), since: ago(120), taskIds: [], orphan: true }),
      request(),
      request({ iid: 215, title: t('Выпуск 3.5'), source: 'test', target: 'main', release: true, orphan: true, taskIds: [], since: ago(2), reviewers: [] }),
    ] },
    builds: { total: 2, items: [
      { id: 9001, repoId: 1, url: `${G}/pipelines/9001`, ref: 'feature/city-filter', mrIid: 214, status: 'running', since: ago(0.2), lost: false,
        jobs: [{ name: 'unit', status: 'running', runner: 'runner-1' }], taskIds: [101], orphan: false },
      { id: 8990, repoId: 1, url: `${G}/pipelines/8990`, ref: 'fix/old-import', mrIid: null, status: 'failed', since: ago(299), lost: false, jobs: [], taskIds: [], orphan: true },
    ] },
    stages: [
      { id: 11, name: t('Тест'), kind: 'test',
        targets: [{ repoId: 1, branch: 'test', environment: 'stand-1', current: deployment({ id: 5, environment: 'stand-1', stageId: 11, ref: 'test', at: ago(20) }), latest: null }],
        tasks: [{ id: 103, at: ago(20) }], tasksTotal: 1, waiting: { total: 1, items: [request({ iid: 212, title: t('Тёмная тема писем'), state: 'merged', since: ago(1), taskIds: [101] })] } },
      { id: 12, name: t('Прод'), kind: 'prod',
        targets: [{ repoId: 1, branch: 'main', environment: 'production', current: deployment({ id: 4, rollback: true }), latest: null }],
        tasks: [], tasksTotal: 0, waiting: { total: 0, items: [] } },
    ],
    history: { total: 3, items: [
      deployment({ id: 5, environment: 'stand-1', stageId: 11, ref: 'test', at: ago(20), taskIds: [103] }),
      deployment({ id: 4, rollback: true }),
      deployment({ id: 3, status: 'failed', ref: 'v3.4.3', at: ago(31) }),
    ] },
    stats: { days: 30, deployments: 6, rollbacks: 1, failed: 1, reviewHours: 7.4, toProdHours: 74 },
    link: { lastEventAt: ago(0.1), pending: 0, failed: 0, apiToken: true },
    journalSince: null, ...over,
  };
}
