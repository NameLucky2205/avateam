// Легенда под доской (GitLab #338): что на карточке значит каждый цвет и
// значок. Чистые функции — состав легенды строится из тех же функций, что и
// сама карточка (severityBadgeClass, priorityFill, gitBadges,
// formatBlockedBadgeLabel, tagStyle), чтобы легенда не разошлась с
// доской при следующей правке. Это подробная часть легенды: краткая строка
// (серьёзность, связи, GitLab) живёт в DevBoardLegend.vue.
import { TASK_SEVERITY_OPTIONS } from '@avateam/shared';

import { tagStyle } from '../tags';
import { DISCIPLINE_BADGE_CLASS, formatBlockedBadgeLabel, severityBadgeClass } from './board-cards';
import { priorityFill } from './board-colors';
import { gitBadges, toneClass } from './board-git';
import type { DevTone } from './dev-tones';

/** Чем нарисован образец в строке легенды. */
export type LegendSample =
  /** Мини-карточка с заливкой и кромкой — как у карточки доски. */
  | { kind: 'fill'; style: Record<string, string>; priority: number | null }
  /** Метка с точкой — DevTag, как на карточке. */
  | { kind: 'tag'; label: string; tone: DevTone }
  /** Бейдж: те же классы, что у бейджа на карточке. */
  | { kind: 'badge'; label: string; class: string; style?: Record<string, string> }
  /** Кружок исполнителя — PersonAvatar, как на карточке. */
  | { kind: 'avatar'; name: string }
  /** Значок; имя разбирает компонент. */
  | { kind: 'icon'; icon: 'done' | 'todo' | 'call' | 'meet' | 'date'; class: string; label?: string }
  /** Полоса выполнения подзадач. */
  | { kind: 'progress' };

export interface LegendItem {
  key: string;
  sample: LegendSample;
  text: string;
}

export interface LegendGroup {
  key: 'severity' | 'color' | 'marks' | 'code';
  title: string;
  items: LegendItem[];
}

/** Что из показанного на доске включено — легенда не объясняет скрытое. */
export interface LegendOptions {
  /** На доске есть карточки, связанные с кодом (boardHasGit). */
  hasGit: boolean;
  /** Тумблеры меню «Вид». */
  priority: boolean;
  overdue: boolean;
  date: boolean;
  ttype: boolean;
  subtasks: boolean;
  assignee: boolean;
  estimate: boolean;
  tags: boolean;
}

/** Имя для образца кружка исполнителя: буквы и цвет считает PersonAvatar. */
const SAMPLE_PERSON = 'Имя Фамилия';
const SAMPLE_TAG = 'тег';

/** Классы пилюль компонента и окружения — те же, что в шаблоне карточки DevBoardView. */
export const COMPONENT_BADGE_CLASS = 'border border-border/70 bg-muted/50 font-medium text-muted-foreground';
export const ENVIRONMENT_BADGE_CLASS = 'border border-border/70 bg-muted/40 text-muted-foreground';

/** Подписи серьёзности — из общего справочника, цвет только у P0 и P1. */
const SEVERITY_ROWS = TASK_SEVERITY_OPTIONS.map((o) => ({
  key: `severity-${o.value.toLowerCase()}`,
  severity: o.value,
  label: o.value,
  text: o.rank <= 1 ? o.shortLabel : `${o.shortLabel} — без цвета`,
}));

const PRIORITY_ROWS: ReadonlyArray<{ key: string; priority: number | null; frozen: boolean; text: string }> = [
  { key: 'priority-high', priority: 1, frozen: false, text: 'Высокий приоритет' },
  { key: 'priority-mid', priority: 2, frozen: false, text: 'Средний приоритет' },
  { key: 'priority-low', priority: 3, frozen: false, text: 'Низкий приоритет' },
  { key: 'frozen', priority: null, frozen: true, text: 'Задача заморожена — голубая целиком' },
];

function gitItem(key: string, git: Parameters<typeof gitBadges>[0], badgeKey: string, text: string): LegendItem | null {
  const b = gitBadges(git).find((x) => x.key === badgeKey);
  if (!b) return null;
  return { key, sample: { kind: 'badge', label: b.label, class: toneClass(b.tone) }, text };
}

/** Состав легенды для текущей доски и текущих настроек вида. */
export function legendGroups(o: LegendOptions): LegendGroup[] {
  const groups: LegendGroup[] = [];

  // Пилюли в шапке карточки: серьёзность красит только P0 и P1, компонент и
  // окружение всегда серые. Классы — те же, что в шаблоне карточки.
  groups.push({
    key: 'severity',
    title: 'Серьёзность, компонент, окружение, направление',
    items: [
      ...SEVERITY_ROWS.map((r) => ({
        key: r.key,
        sample: { kind: 'badge' as const, label: r.label, class: `border ${severityBadgeClass(r.severity)}` },
        text: r.text,
      })),
      {
        key: 'component',
        sample: { kind: 'badge', label: 'web', class: COMPONENT_BADGE_CLASS },
        text: 'Компонент: какая часть продукта затронута',
      },
      {
        key: 'environment',
        sample: { kind: 'badge', label: 'prod', class: ENVIRONMENT_BADGE_CLASS },
        text: 'Окружение, где нашли проблему',
      },
      {
        key: 'discipline',
        sample: { kind: 'badge', label: 'Frontend', class: `border ${DISCIPLINE_BADGE_CLASS}` },
        text: 'Направление работы: код, дизайн, контент, управление',
      },
    ],
  });

  if (o.priority) {
    groups.push({
      key: 'color',
      title: 'Приоритет — полоса слева',
      items: PRIORITY_ROWS.map((r) => ({
        key: r.key,
        sample: { kind: 'fill', style: priorityFill(r.priority, r.frozen), priority: r.priority },
        text: r.text,
      })),
    });
  }

  const marks: LegendItem[] = [
    {
      key: 'blocked',
      sample: {
        kind: 'tag',
        label: formatBlockedBadgeLabel({ blockedByCount: 2, blockedByKeys: ['AVA-…'] }),
        tone: 'danger',
      },
      text: 'Ждёт другую задачу: пока та открыта, эта заблокирована. «+1» — блокеров больше одного',
    },
    {
      key: 'blocking',
      sample: { kind: 'tag', label: 'Блокирует 2', tone: 'warning' },
      text: 'Столько открытых задач ждут эту',
    },
  ];
  if (o.overdue) {
    marks.push({
      key: 'overdue',
      sample: { kind: 'badge', label: '5 дней', class: 'font-semibold text-destructive' },
      text: 'На столько дней просрочена',
    });
  }
  if (o.date) {
    marks.push({
      key: 'due-red',
      sample: { kind: 'icon', icon: 'date', class: 'text-destructive', label: 'срок' },
      text: 'Красный срок — день срока прошёл, а задача не закрыта',
    });
  }
  marks.push(
    {
      key: 'done',
      sample: { kind: 'icon', icon: 'done', class: 'text-status-success-fg' },
      text: 'Задача закрыта; её название зачёркнуто',
    },
    {
      key: 'todo',
      sample: { kind: 'icon', icon: 'todo', class: 'text-muted-foreground' },
      text: 'Задача открыта; щелчок по кружку выполняет её',
    },
    {
      key: 'status',
      sample: { kind: 'badge', label: 'Отменена', class: 'bg-muted font-medium text-foreground/70' },
      text: 'Статус закрытой задачи, если колонка говорит другое',
    },
  );
  if (o.ttype) {
    marks.push(
      { key: 'call', sample: { kind: 'icon', icon: 'call', class: 'text-muted-foreground' }, text: 'Звонок' },
      { key: 'meet', sample: { kind: 'icon', icon: 'meet', class: 'text-muted-foreground' }, text: 'Встреча' },
    );
  }
  if (o.subtasks) {
    marks.push({ key: 'subtasks', sample: { kind: 'progress' }, text: 'Сколько подзадач выполнено' });
  }
  if (o.assignee) {
    marks.push({
      key: 'assignee',
      sample: {
        kind: 'avatar',
        name: SAMPLE_PERSON,
      },
      text: 'Исполнитель; цвет кружка только отличает людей друг от друга',
    });
  }
  if (o.estimate) {
    marks.push({
      key: 'no-estimate',
      sample: { kind: 'badge', label: '?', class: 'text-muted-foreground/50' },
      text: 'Оценка не задана',
    });
  }
  if (o.tags) {
    marks.push({
      key: 'tag',
      sample: { kind: 'badge', label: SAMPLE_TAG, class: 'font-medium', style: tagStyle(SAMPLE_TAG) },
      text: 'Тег; цвет задаётся в справочнике тегов',
    });
  }
  groups.push({ key: 'marks', title: 'Значки', items: marks });

  if (o.hasGit) {
    const none = { mr: null, pipeline: null, stages: [] as string[], deployFailed: false };
    const code = [
      gitItem('mr-draft', { ...none, mr: 'draft' }, 'mr', 'Merge request — черновик'),
      gitItem('mr-opened', { ...none, mr: 'opened' }, 'mr', 'Merge request открыт, на проверке'),
      gitItem('mr-merged', { ...none, mr: 'merged' }, 'mr', 'Merge request влит'),
      gitItem('mr-closed', { ...none, mr: 'closed' }, 'mr', 'Merge request закрыт без слияния'),
      gitItem('pipeline-success', { ...none, pipeline: 'success' }, 'pipeline', 'Пайплайн прошёл'),
      gitItem('pipeline-failed', { ...none, pipeline: 'failed' }, 'pipeline', 'Пайплайн упал'),
      gitItem('pipeline-running', { ...none, pipeline: 'running' }, 'pipeline', 'Пайплайн идёт или ждёт'),
      gitItem('pipeline-other', { ...none, pipeline: 'canceled' }, 'pipeline', 'Пайплайн отменён или пропущен'),
      gitItem('stage-test', { ...none, stages: ['test'] }, 'stage-test', 'Выложено на тест'),
      gitItem('stage-prod', { ...none, stages: ['prod'] }, 'stage-prod', 'Выложено на прод'),
      // Окружения кроме теста и прода сервер называет их собственным именем.
      gitItem('stage-other', { ...none, stages: ['demo'] }, 'stage-demo', 'Выложено в другое окружение — на метке его имя'),
      gitItem('deploy-failed', { ...none, deployFailed: true }, 'deploy-failed', 'Последняя выкладка не прошла'),
    ].filter((x): x is LegendItem => x !== null);
    groups.push({ key: 'code', title: 'Код задачи', items: code });
  }

  return groups;
}
