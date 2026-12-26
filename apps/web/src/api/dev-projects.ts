// Экран «Проекты» одним ответом: продукты и сводная строка каждого проекта (GitLab #389).
// Все числа сервер считает по тому, что доступно спрашивающему.
import { req } from '../http';
import type { ProjectCodeMode, ProjectKind } from './boards';
import type { ProjectHealth } from './dev-project-updates';

export interface OverviewSprint {
  name: string;
  boardId: number;
  startsOn: string | null;
  endsOn: string | null;
  tasks: number;
  doneTasks: number;
  /** 0 — оценок нет: ход считаем задачами. */
  points: number;
  donePoints: number;
}
export interface OverviewProject {
  id: number;
  title: string;
  status: string | null;
  finished: boolean;
  kind: ProjectKind | null;
  codeMode: ProjectCodeMode | null;
  taskKey: string | null;
  logoUrl: string | null;
  parentId: number | null;
  isProductRoot: boolean;
  product: { id: number; title: string } | null;
  repo: string | null;
  repos: number;
  hasOwner: boolean;
  people: number;
  agents: number;
  mine: boolean;
  tasks: { total: number; open: number; overdue: number; unsorted: number };
  intake: number;
  backlog: number;
  sprint: OverviewSprint | null;
  activeSprints: number;
  /** null — открытых рабочих досок у проекта нет. */
  flow: { inWork: number; limit: number | null; usesSprints: boolean } | null;
  /** Доля проекта в ближайшем релизе его продукта; null — открытого релиза нет. */
  release: { boardId: number; name: string; version: string | null; total: number; closed: number; percent: number } | null;
  health: { health: ProjectHealth | null; summary: string | null; updatedAt: string | null; updateOverdue: boolean; dueShiftsCount: number } | null;
}
export interface OverviewStand {
  stage: string;
  /** null — выложена ветка, а не тег с номером версии. */
  version: string | null;
  sha: string;
  at: string | null;
  repo: string;
}
export interface OverviewProduct {
  id: number;
  title: string;
  logoUrl: string | null;
  hasOwner: boolean;
  projects: number;
  /** Чья схема выкладки используется; null — её не завели. */
  schemeProjectId: number | null;
  /** Какие этапы есть в схеме выкладки; нет поля — старый сервер. */
  stages?: Array<'prod' | 'test'>;
  prod: OverviewStand | null;
  test: OverviewStand | null;
  release: {
    id: number; boardId: number; name: string; version: string | null; endsOn: string | null; total: number; closed: number; percent: number;
  } | null;
  openReleases: number;
  forecast: { p50: string | null; p85: string | null; historyWeeks: number; minWeeks: number } | null;
}
export interface ProjectsOverview { products: OverviewProduct[]; projects: OverviewProject[] }

export const devProjectsApi = {
  overview: () => req<ProjectsOverview>('/api/dev/projects/overview'),
};
