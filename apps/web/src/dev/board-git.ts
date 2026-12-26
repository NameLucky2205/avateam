// Код задачи на доске и в карточке (GitLab #166): бейджи MR, пайплайна и
// выкладки, фильтр доски, ключ задачи для ветки. Чистые функции — шаблоны
// только рисуют.
import { reactive } from 'vue';
import type { BoardCardGit } from '../api';

export type GitTone = 'good' | 'bad' | 'wait' | 'muted' | 'info';

export interface GitBadge {
  key: string;
  label: string;
  tone: GitTone;
  title: string;
}

export type GitFilter = 'all' | 'pipeline-failed' | 'on-test' | 'on-prod' | 'has-mr';

export const GIT_FILTERS: ReadonlyArray<{ key: GitFilter; label: string }> = [
  { key: 'all', label: 'Код: все' },
  { key: 'pipeline-failed', label: 'Упал пайплайн' },
  { key: 'on-test', label: 'На тесте' },
  { key: 'on-prod', label: 'На проде' },
  { key: 'has-mr', label: 'Есть MR' },
];

const MR_LABEL: Record<string, { label: string; tone: GitTone; title: string }> = {
  draft: { label: 'MR черновик', tone: 'muted', title: 'Merge request — черновик' },
  opened: { label: 'MR', tone: 'info', title: 'Merge request открыт — на проверке' },
  merged: { label: 'MR влит', tone: 'good', title: 'Merge request влит' },
  closed: { label: 'MR закрыт', tone: 'muted', title: 'Merge request закрыт без слияния' },
};

const PIPELINE_TITLE: Record<string, string> = {
  success: 'Пайплайн прошёл',
  failed: 'Пайплайн упал',
  running: 'Пайплайн идёт',
  pending: 'Пайплайн ждёт раннера',
  created: 'Пайплайн создан',
  canceled: 'Пайплайн отменён',
  skipped: 'Пайплайн пропущен',
  manual: 'Пайплайн ждёт ручного запуска',
};

export function pipelineTone(status: string): GitTone {
  if (status === 'success') return 'good';
  if (status === 'failed') return 'bad';
  if (['running', 'pending', 'created', 'preparing', 'waiting_for_resource', 'manual'].includes(status)) return 'wait';
  return 'muted';
}

export function pipelineTitle(status: string): string {
  return PIPELINE_TITLE[status] ?? `Пайплайн: ${status}`;
}

/** Бейджи карточки по сводке git; без связей с кодом — пусто. */
export function gitBadges(git: BoardCardGit | undefined): GitBadge[] {
  if (!git) return [];
  const out: GitBadge[] = [];
  if (git.mr) {
    const m = MR_LABEL[git.mr];
    if (m) out.push({ key: 'mr', ...m });
  }
  if (git.pipeline) {
    out.push({ key: 'pipeline', label: '●', tone: pipelineTone(git.pipeline), title: pipelineTitle(git.pipeline) });
  }
  for (const s of git.stages) out.push({ key: `stage-${s}`, label: s, tone: s === 'prod' ? 'good' : 'info', title: `Выложено: ${s}` });
  if (git.deployFailed) out.push({ key: 'deploy-failed', label: 'Сбой выкладки', tone: 'bad', title: 'Последняя выкладка не прошла — на окружении прежняя версия' });
  return out;
}

export function matchesGitFilter(card: { git?: BoardCardGit }, filter: GitFilter): boolean {
  const g = card.git;
  if (filter === 'all') return true;
  if (!g) return false;
  if (filter === 'pipeline-failed') return g.pipeline === 'failed';
  if (filter === 'on-prod') return g.stages.includes('prod');
  if (filter === 'on-test') return g.stages.includes('test');
  return g.mr != null;
}

/** Цвет бейджа: классы Tailwind на oklch-токенах темы. */
export function toneClass(tone: GitTone): string {
  if (tone === 'good') return 'bg-status-success-bg text-status-success-fg';
  if (tone === 'bad') return 'bg-status-danger-bg text-status-danger-fg';
  if (tone === 'wait') return 'bg-status-warning-bg text-status-warning-fg';
  if (tone === 'info') return 'bg-status-info-bg text-status-info-fg';
  return 'bg-muted text-muted-foreground';
}

/** Общий ключ задач: им подписана любая задача, у проекта которой своего ключа нет. */
export const COMMON_TASK_KEY = 'AVA';

/**
 * Ключ задачи для ветки, коммита и MR — как его понимает вебхук. С ключом
 * проекта — «KZ-60408», без него — «AVA-60408»; номер в обоих случаях один,
 * и оба написания находят ту же задачу (GitLab #372).
 */
export function taskKey(recordId: number, projectKey?: string | null): string {
  const key = projectKey && /^[A-Z][A-Z0-9]{1,5}$/.test(projectKey) ? projectKey : COMMON_TASK_KEY;
  return `${key}-${recordId}`;
}

/** Ключи проектов по доскам: списки задач с разных досок узнают ключ по номеру доски. */
const boardKeys = reactive(new Map<number, string>());
export function rememberBoardKeys(boards: ReadonlyArray<{ id: number; projectTaskKey?: string | null }>): void {
  for (const b of boards) {
    if (b.projectTaskKey) boardKeys.set(b.id, b.projectTaskKey);
    else boardKeys.delete(b.id);
  }
}
export function boardProjectKey(boardId: number | null | undefined): string | null {
  return boardId == null ? null : boardKeys.get(boardId) ?? null;
}

/** Имя ветки по задаче: ключ и латинские слова названия, не длиннее 60 знаков. */
export function branchNameFor(recordId: number, title: string, projectKey?: string | null): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return `feature/${taskKey(recordId, projectKey)}${slug ? `-${slug}` : ''}`;
}
