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
import { i18n, t } from '@/i18n';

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
const SAMPLE_PERSON = i18n('Имя Фамилия');
const SAMPLE_TAG = i18n('тег');

/** Классы пилюль компонента и окружения — те же, что в шаблоне карточки DevBoardView. */
export const COMPONENT_BADGE_CLASS = 'border border-border/70 bg-muted/50 font-medium text-muted-foreground';
export const ENVIRONMENT_BADGE_CLASS = 'border border-border/70 bg-muted/40 text-muted-foreground';

const PRIORITY_ROWS: ReadonlyArray<{ key: string; priority: number | null; frozen: boolean; text: string }> = [
  { key: 'priority-high', priority: 1, frozen: false, text: i18n('Высокий приоритет') },
  { key: 'priority-mid', priority: 2, frozen: false, text: i18n('Средний приоритет') },
  { key: 'priority-low', priority: 3, frozen: false, text: i18n('Низкий приоритет') },
  { key: 'frozen', priority: null, frozen: true, text: i18n('Задача заморожена — голубая целиком') },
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
    title: t('Серьёзность, компонент, окружение, направление'),
    items: [
      ...TASK_SEVERITY_OPTIONS.map((o) => {
        const short = t(o.shortLabel);
        return {
          key: `severity-${o.value.toLowerCase()}`,
          sample: { kind: 'badge' as const, label: o.value, class: `border ${severityBadgeClass(o.value)}` },
          text: o.rank <= 1 ? short : t('{v0} — без цвета', { v0: short }),
        };
      }),
      {
        key: 'component',
        sample: { kind: 'badge', label: 'web', class: COMPONENT_BADGE_CLASS },
        text: t('Компонент: какая часть продукта затронута'),
      },
      {
        key: 'environment',
        sample: { kind: 'badge', label: 'prod', class: ENVIRONMENT_BADGE_CLASS },
        text: t('Окружение, где нашли проблему'),
      },
      {
        key: 'discipline',
        sample: { kind: 'badge', label: 'Frontend', class: `border ${DISCIPLINE_BADGE_CLASS}` },
        text: t('Направление работы: код, дизайн, контент, управление'),
      },
    ],
  });

  if (o.priority) {
    groups.push({
      key: 'color',
      title: t('Приоритет — полоса слева'),
      items: PRIORITY_ROWS.map((r) => ({
        key: r.key,
        sample: { kind: 'fill', style: priorityFill(r.priority, r.frozen), priority: r.priority },
        text: t(r.text),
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
      text: t('Ждёт другую задачу: пока та открыта, эта заблокирована. «+1» — блокеров больше одного'),
    },
    {
      key: 'blocking',
      sample: { kind: 'tag', label: t('Блокирует 2'), tone: 'warning' },
      text: t('Столько открытых задач ждут эту'),
    },
  ];
  if (o.overdue) {
    marks.push({
      key: 'overdue',
      sample: { kind: 'badge', label: t('5 дней'), class: 'font-semibold text-destructive' },
      text: t('На столько дней просрочена'),
    });
  }
  if (o.date) {
    marks.push({
      key: 'due-red',
      sample: { kind: 'icon', icon: 'date', class: 'text-destructive', label: t('срок') },
      text: t('Красный срок — день срока прошёл, а задача не закрыта'),
    });
  }
  marks.push(
    {
      key: 'done',
      sample: { kind: 'icon', icon: 'done', class: 'text-status-success-fg' },
      text: t('Задача закрыта; её название зачёркнуто'),
    },
    {
      key: 'todo',
      sample: { kind: 'icon', icon: 'todo', class: 'text-muted-foreground' },
      text: t('Задача открыта; щелчок по кружку выполняет её'),
    },
    {
      key: 'status',
      sample: { kind: 'badge', label: t('Отменена'), class: 'bg-muted font-medium text-foreground/70' },
      text: t('Статус закрытой задачи, если колонка говорит другое'),
    },
  );
  if (o.ttype) {
    marks.push(
      { key: 'call', sample: { kind: 'icon', icon: 'call', class: 'text-muted-foreground' }, text: t('Звонок') },
      { key: 'meet', sample: { kind: 'icon', icon: 'meet', class: 'text-muted-foreground' }, text: t('Встреча') },
    );
  }
  if (o.subtasks) {
    marks.push({ key: 'subtasks', sample: { kind: 'progress' }, text: t('Сколько подзадач выполнено') });
  }
  if (o.assignee) {
    marks.push({
      key: 'assignee',
      sample: {
        kind: 'avatar',
        name: t(SAMPLE_PERSON),
      },
      text: t('Исполнитель; цвет кружка только отличает людей друг от друга'),
    });
  }
  if (o.estimate) {
    marks.push({
      key: 'no-estimate',
      sample: { kind: 'badge', label: '?', class: 'text-muted-foreground/50' },
      text: t('Оценка не задана'),
    });
  }
  if (o.tags) {
    marks.push({
      key: 'tag',
      sample: { kind: 'badge', label: t(SAMPLE_TAG), class: 'font-medium', style: tagStyle(SAMPLE_TAG) },
      text: t('Тег; цвет задаётся в справочнике тегов'),
    });
  }
  groups.push({ key: 'marks', title: t('Значки'), items: marks });

  if (o.hasGit) {
    const none = { mr: null, pipeline: null, stages: [] as string[], deployFailed: false };
    const code = [
      gitItem('mr-draft', { ...none, mr: 'draft' }, 'mr', t('Merge request — черновик')),
      gitItem('mr-opened', { ...none, mr: 'opened' }, 'mr', t('Merge request открыт, на проверке')),
      gitItem('mr-merged', { ...none, mr: 'merged' }, 'mr', t('Merge request влит')),
      gitItem('mr-closed', { ...none, mr: 'closed' }, 'mr', t('Merge request закрыт без слияния')),
      gitItem('pipeline-success', { ...none, pipeline: 'success' }, 'pipeline', t('Пайплайн прошёл')),
      gitItem('pipeline-failed', { ...none, pipeline: 'failed' }, 'pipeline', t('Пайплайн упал')),
      gitItem('pipeline-running', { ...none, pipeline: 'running' }, 'pipeline', t('Пайплайн идёт или ждёт')),
      gitItem('pipeline-other', { ...none, pipeline: 'canceled' }, 'pipeline', t('Пайплайн отменён или пропущен')),
      gitItem('stage-test', { ...none, stages: ['test'] }, 'stage-test', t('Выложено на тест')),
      gitItem('stage-prod', { ...none, stages: ['prod'] }, 'stage-prod', t('Выложено на прод')),
      // Окружения кроме теста и прода сервер называет их собственным именем.
      gitItem('stage-other', { ...none, stages: ['demo'] }, 'stage-demo', t('Выложено в другое окружение — на метке его имя')),
      gitItem('deploy-failed', { ...none, deployFailed: true }, 'deploy-failed', t('Последняя выкладка не прошла')),
    ].filter((x): x is LegendItem => x !== null);
    groups.push({ key: 'code', title: t('Код задачи'), items: code });
  }

  return groups;
}
