import { req } from '../http';
import type { TaskResolution } from '../dev/task-resolution';

export interface ReleaseOption {
  name: string;
  milestoneId: number | null;
  dueAt: string | null;
  foundCount: number;
  fixedCount: number;
}

export interface ReleaseTaskItem {
  id: number;
  key: string;
  title: string;
  statusKey: string | null;
  statusName: string | null;
  statusActive: boolean | null;
  resolution: TaskResolution | null;
  priority: number | null;
  foundInRelease: string | null;
  fixedInRelease: string | null;
  projectId: number | null;
  projectName: string | null;
}

export interface ResolutionCounts {
  done: number;
  wont_do: number;
  duplicate: number;
  cannot_reproduce: number;
  unset: number;
}

export interface ReleaseReport {
  selectedRelease: string | null;
  releases: ReleaseOption[];
  broken: ReleaseTaskItem[];
  fixed: ReleaseTaskItem[];
  resolutions: ResolutionCounts;
}

export const devReleasesApi = {
  report(opts: {
    release?: string | null; projectId?: number | null; slice?: string; discipline?: string | null;
  } = {}): Promise<ReleaseReport> {
    const q = new URLSearchParams();
    // Срез «все» параметров не добавляет: запрос остаётся прежним.
    if (opts.slice && opts.slice !== 'all') q.set('slice', opts.slice);
    if (opts.discipline) q.set('discipline', opts.discipline);
    if (opts.release && opts.release.trim()) q.set('release', opts.release.trim());
    if (opts.projectId != null && opts.projectId > 0) q.set('projectId', String(opts.projectId));
    const qs = q.toString();
    return req<ReleaseReport>(`/api/dev/releases/report${qs ? `?${qs}` : ''}`);
  },
};
