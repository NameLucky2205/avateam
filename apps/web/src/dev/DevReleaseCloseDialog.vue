<script setup lang="ts">
// Закрытие релиза (доски вех и релиза продукта) с решением по каждой незакрытой задаче (GitLab #342, #386, #427).
import { computed, ref, watch } from 'vue';
import { SPRINT_DROP_REASONS, type SprintDropReasonKey } from '@avateam/shared';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/sonner';
import { AlertTriangle, Loader2 } from '@/components/icons';
import {
  api,
  type Board,
  type ReleaseCloseDecisionAction,
  type ReleaseCloseDecisionInput,
  type ReleaseCloseDefaultDecision,
  type ReleaseClosePreview,
  type ReleaseOpenTask,
  type ReleaseTargetOption,
} from '../api';
import { RELEASE_SCOPE_NOTE, releaseTitle } from './product-release';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import { t as tr, intlLocale, tp } from '@/i18n';

const props = defineProps<{
  open: boolean;
  board: Board;
  boards?: Board[];
}>();

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'closed'): void;
}>();

interface TaskChoice {
  action: ReleaseCloseDecisionAction;
  dropReason: SprintDropReasonKey | null;
  dropNote: string;
  targetReleaseId: number | null;
}

const loading = ref(false);
const saving = ref(false);
const error = ref('');
const openCount = ref(0);
const boardOpenTasks = ref<ReleaseOpenTask[]>([]);
const boardOpenTasksTruncated = ref(false);
const targetOptions = ref<ReleaseTargetOption[]>([]);
const targetBoardId = ref<number | null>(null);
/**
 * Релиз продукта (GitLab #386): задачи других проектов на доске не стоят, и куда
 * деть незакрытые (в том числе скрытые от закрывающего), нужно знать всегда.
 */
const release = ref<ReleaseClosePreview['release']>(null);
const nextRelease = ref<number | 'backlog' | ''>('');
const choices = ref<Map<number, TaskChoice>>(new Map());
const bulkAction = ref<ReleaseCloseDecisionAction>('next_release');
const bulkDropReason = ref<SprintDropReasonKey | null>(null);
const bulkDropNote = ref('');
let generation = 0;

/** Все видимые незакрытые задачи релиза без дублей (связанные + карточки доски). */
const tasks = computed<ReleaseOpenTask[]>(() => {
  const byId = new Map<number, ReleaseOpenTask>();
  for (const t of release.value?.openTasks ?? []) byId.set(t.id, t);
  for (const t of boardOpenTasks.value) if (!byId.has(t.id)) byId.set(t.id, t);
  return [...byId.values()];
});

const releaseOpenTasksTruncated = computed(() =>
  Boolean(release.value && (
    release.value.openTasksTruncated === true
    || release.value.openVisible > (release.value.openTasks?.length ?? 0)
  )),
);

const isTruncated = computed(() =>
  boardOpenTasksTruncated.value || releaseOpenTasksTruncated.value,
);

const totalOpenCount = computed(() =>
  release.value
    ? Math.max(release.value.openVisible, tasks.value.length, openCount.value)
    : Math.max(openCount.value, tasks.value.length),
);

const hiddenOverflowCount = computed(() => Math.max(0, totalOpenCount.value - tasks.value.length));

const releaseTargets = computed(() => release.value?.targets ?? []);

const fallbackTargets = computed<ReleaseTargetOption[]>(() =>
  (props.boards ?? [])
    .filter((b) => b.id !== props.board.id && !b.closedAt && (b.kind === 'milestones' || b.kind === 'standard'))
    .sort((a, b) => {
      const sameA = props.board.projectId != null && a.projectId === props.board.projectId ? 0 : 1;
      const sameB = props.board.projectId != null && b.projectId === props.board.projectId ? 0 : 1;
      if (sameA !== sameB) return sameA - sameB;
      if ((a.kind === 'milestones') !== (b.kind === 'milestones')) return a.kind === 'milestones' ? -1 : 1;
      return a.name.localeCompare(b.name, intlLocale());
    })
    .map(({ id, name, kind, projectId, projectName }) => ({ id, name, kind, projectId, projectName })),
);

const options = computed(() => (targetOptions.value.length > 0 ? targetOptions.value : fallbackTargets.value));

const defaultNextReleaseId = computed<number | null>(() =>
  (typeof nextRelease.value === 'number' ? nextRelease.value : releaseTargets.value[0]?.id ?? null),
);

const hasNextTarget = computed(() =>
  (release.value ? releaseTargets.value.length > 0 : options.value.length > 0),
);

function choiceOf(id: number): TaskChoice {
  return choices.value.get(id) ?? {
    action: release.value && releaseTargets.value.length === 0 ? 'backlog' : 'next_release',
    dropReason: null,
    dropNote: '',
    targetReleaseId: null,
  };
}

function patchChoice(id: number, patch: Partial<TaskChoice>): void {
  const next = new Map(choices.value);
  next.set(id, { ...choiceOf(id), ...patch });
  choices.value = next;
}

const effectiveBulkAction = computed<ReleaseCloseDecisionAction>(() => {
  if (bulkAction.value === 'next_release' && release.value && nextRelease.value === 'backlog') {
    return 'backlog';
  }
  return bulkAction.value;
});

const bulkActionLabel = computed(() => {
  if (effectiveBulkAction.value === 'backlog') return tr('В бэклог');
  if (effectiveBulkAction.value === 'drop') return tr('Не делаем');
  return tr('В следующий релиз');
});

function setAll(action: ReleaseCloseDecisionAction): void {
  if (action === 'next_release' && !hasNextTarget.value) return;
  bulkAction.value = action;
  if (isTruncated.value && release.value) {
    if (action === 'backlog') {
      nextRelease.value = 'backlog';
    } else if (action === 'next_release' && typeof nextRelease.value !== 'number') {
      nextRelease.value = releaseTargets.value[0]?.id ?? 'backlog';
    }
  }
  const next = new Map<number, TaskChoice>();
  for (const t of tasks.value) {
    const cur = choiceOf(t.id);
    if (action === 'drop' && t.canChange === false) {
      next.set(t.id, cur);
    } else {
      next.set(t.id, {
        ...cur,
        action,
        ...(action === 'drop' && !cur.dropReason && bulkDropReason.value ? { dropReason: bulkDropReason.value } : {}),
      });
    }
  }
  choices.value = next;
}

function pickBulkDropReason(reason: SprintDropReasonKey): void {
  bulkDropReason.value = reason;
  const next = new Map(choices.value);
  let changed = false;
  for (const t of tasks.value) {
    const cur = choiceOf(t.id);
    if (cur.action === 'drop' && !cur.dropReason) {
      next.set(t.id, { ...cur, dropReason: reason });
      changed = true;
    }
  }
  if (changed) choices.value = next;
}

const summaryCounts = computed(() => {
  let nextCount = 0;
  let backlogCount = 0;
  let dropCount = 0;
  for (const t of tasks.value) {
    const a = choiceOf(t.id).action;
    if (a === 'next_release') nextCount += 1;
    else if (a === 'backlog') backlogCount += 1;
    else dropCount += 1;
  }
  if (isTruncated.value && hiddenOverflowCount.value > 0) {
    if (effectiveBulkAction.value === 'next_release') nextCount += hiddenOverflowCount.value;
    else if (effectiveBulkAction.value === 'backlog') backlogCount += hiddenOverflowCount.value;
    else dropCount += hiddenOverflowCount.value;
  }
  return { nextCount, backlogCount, dropCount };
});

const needsBoardCarryover = computed(() =>
  !release.value && (
    tasks.value.some((t) => choiceOf(t.id).action === 'next_release')
    || (isTruncated.value && effectiveBulkAction.value === 'next_release')
  ),
);

const needsProductNextRelease = computed(() =>
  release.value != null && (
    tasks.value.some((t) => choiceOf(t.id).action === 'next_release')
    || (isTruncated.value && effectiveBulkAction.value === 'next_release')
  ),
);

const missingDropReasonCount = computed(() =>
  tasks.value.filter((t) => choiceOf(t.id).action === 'drop' && !choiceOf(t.id).dropReason).length
  + (isTruncated.value && effectiveBulkAction.value === 'drop' && !bulkDropReason.value ? Math.max(1, hiddenOverflowCount.value) : 0),
);

const problem = computed<string | null>(() => {
  if (loading.value) return null;
  // Предпросмотр релиза не пришёл: закрывать, не задав вопроса, нельзя.
  if (props.board.release && !release.value) return tr('Не удалось загрузить состав релиза');
  if (missingDropReasonCount.value > 0) {
    const n = missingDropReasonCount.value;
    return tr('Укажите, почему не делаем: {v0} {v1}', { v0: n, v1: tp(n, ['задача', 'задачи', 'задач'], ['task', 'tasks']) });
  }
  if (tasks.value.length > 0) {
    if (release.value) {
      if (needsProductNextRelease.value) {
        const unresolvedTask = tasks.value.some((t) => {
          const c = choiceOf(t.id);
          return c.action === 'next_release' && (c.targetReleaseId ?? defaultNextReleaseId.value) == null;
        });
        const unresolvedBulk = isTruncated.value
          && effectiveBulkAction.value === 'next_release'
          && defaultNextReleaseId.value == null;
        if (unresolvedTask || unresolvedBulk) return tr('Выберите следующий релиз для переноса задач');
      }
    } else if (needsBoardCarryover.value && targetBoardId.value == null) {
      return tr('Нет открытых релизов или досок для переноса');
    }
    return null;
  }
  if (openCount.value > 0 && targetBoardId.value == null) {
    return tr('Нет открытых релизов или досок для переноса');
  }
  if (release.value && nextRelease.value === '') {
    return tr('Выберите, куда перейдут незакрытые задачи проектов');
  }
  return null;
});

const canSubmit = computed(() => !loading.value && !saving.value && problem.value === null);

function pickDefaultTarget(): void {
  const list = options.value;
  if (targetBoardId.value != null && list.some((o) => o.id === targetBoardId.value)) return;
  targetBoardId.value = list[0]?.id ?? null;
}

function initChoices(): void {
  const next = new Map<number, TaskChoice>();
  const defaultAction: ReleaseCloseDecisionAction = release.value
    ? (releaseTargets.value.length > 0 ? 'next_release' : 'backlog')
    : 'next_release';
  bulkAction.value = defaultAction;
  bulkDropReason.value = null;
  bulkDropNote.value = '';
  for (const t of tasks.value) {
    // targetReleaseId: null означает «наследовать общий «Следующий релиз» из шапки».
    next.set(t.id, { action: defaultAction, dropReason: null, dropNote: '', targetReleaseId: null });
  }
  choices.value = next;
}

async function loadPreview(): Promise<void> {
  const current = ++generation;
  loading.value = true;
  error.value = '';
  try {
    const preview = await api.boards.closeReleaseCheck(props.board.id);
    if (current !== generation) return;
    openCount.value = preview.openCount;
    boardOpenTasks.value = preview.openTasks;
    boardOpenTasksTruncated.value = preview.openTasksTruncated === true || preview.openCount > preview.openTasks.length;
    targetOptions.value = preview.targetOptions;
    release.value = preview.release ?? null;
    if (preview.release) {
      const hasVisible = (preview.release.openTasks?.length ?? 0) > 0 || preview.openTasks.length > 0;
      nextRelease.value = hasVisible ? (preview.release.targets[0]?.id ?? 'backlog') : '';
    } else {
      nextRelease.value = '';
    }
    pickDefaultTarget();
    initChoices();
  } catch (e) {
    if (current !== generation) return;
    error.value = e instanceof Error ? e.message : tr('Не удалось проверить открытые задачи релиза');
    openCount.value = props.board.cardCount ?? 0;
    boardOpenTasks.value = [];
    boardOpenTasksTruncated.value = false;
    targetOptions.value = [];
    release.value = null;
    choices.value = new Map();
    pickDefaultTarget();
  } finally {
    if (current === generation) loading.value = false;
  }
}

watch(() => props.open, (v) => {
  if (v) void loadPreview();
}, { immediate: true });

// Когда пользователь меняет общий «Следующий релиз» в шапке, все задачи,
// наследовавшие предыдущий дефолт (null или prev), получают новое значение.
watch(nextRelease, (val, prev) => {
  if (typeof val !== 'number' || !tasks.value.length) return;
  const next = new Map(choices.value);
  let changed = false;
  for (const t of tasks.value) {
    const cur = choiceOf(t.id);
    if (cur.action === 'next_release' && typeof prev === 'number' && cur.targetReleaseId === prev) {
      next.set(t.id, { ...cur, targetReleaseId: null });
      changed = true;
    }
  }
  if (changed) choices.value = next;
});

function buildDecisions(): ReleaseCloseDecisionInput[] {
  return tasks.value.map((t): ReleaseCloseDecisionInput => {
    const c = choiceOf(t.id);
    if (c.action === 'drop') {
      return {
        recordId: t.id,
        action: 'drop',
        dropReason: c.dropReason ?? 'other',
        ...(c.dropNote.trim() ? { dropNote: c.dropNote.trim() } : {}),
        ...((t.openChildren ?? 0) > 0 ? { closeChildren: true } : {}),
      };
    }
    if (c.action === 'backlog') {
      return { recordId: t.id, action: 'backlog' };
    }
    if (release.value) {
      return {
        recordId: t.id,
        action: 'next_release',
        targetReleaseId: c.targetReleaseId ?? defaultNextReleaseId.value,
      };
    }
    return {
      recordId: t.id,
      action: 'next_release',
      targetBoardId: targetBoardId.value,
    };
  });
}

function buildDefaultDecision(): ReleaseCloseDefaultDecision | undefined {
  if (!isTruncated.value) return undefined;
  const action = effectiveBulkAction.value;
  if (action === 'backlog') return { action: 'backlog' };
  if (action === 'drop') {
    return {
      action: 'drop',
      dropReason: bulkDropReason.value ?? 'other',
      ...(bulkDropNote.value.trim() ? { dropNote: bulkDropNote.value.trim() } : {}),
      closeChildren: true,
    };
  }
  if (release.value) {
    const targetRelId = defaultNextReleaseId.value;
    return targetRelId != null
      ? { action: 'next_release', targetReleaseId: targetRelId }
      : { action: 'backlog' };
  }
  return {
    action: 'next_release',
    targetBoardId: targetBoardId.value,
  };
}

async function submit(): Promise<void> {
  if (!canSubmit.value) return;
  saving.value = true;
  error.value = '';
  try {
    const hasTaskRows = tasks.value.length > 0;
    const decisions = hasTaskRows ? buildDecisions() : undefined;
    const defaultDecision = hasTaskRows ? buildDefaultDecision() : undefined;
    const productCarryId = release.value
      ? (typeof nextRelease.value === 'number' ? nextRelease.value : null)
      : undefined;
    const boardCarryId = release.value
      ? (openCount.value > 0 && summaryCounts.value.nextCount > 0 ? targetBoardId.value : null)
      : (hasTaskRows
          ? (summaryCounts.value.nextCount > 0 ? targetBoardId.value : null)
          : (openCount.value > 0 ? targetBoardId.value : null));

    const res = await api.boards.closeRelease(props.board.id, {
      carryoverBoardId: boardCarryId,
      ...(release.value ? { carryoverReleaseId: productCarryId } : {}),
      ...(decisions ? { decisions } : {}),
      ...(defaultDecision ? { defaultDecision } : {}),
    });

    if (res.carriedCards > 0) {
      toast.success(tr('Релиз закрыт, перенесено задач: {v0}', { v0: res.carriedCards }));
    } else if (hasTaskRows) {
      const { nextCount, backlogCount, dropCount } = summaryCounts.value;
      const parts = [
        nextCount > 0 ? tr('перенесено: {v0}', { v0: nextCount }) : '',
        backlogCount > 0 ? tr('в бэклог: {v0}', { v0: backlogCount }) : '',
        dropCount > 0 ? tr('отменено: {v0}', { v0: dropCount }) : '',
      ].filter(Boolean);
      toast.success(parts.length ? tr('Релиз закрыт ({v0})', { v0: parts.join(', ') }) : tr('Релиз закрыт'));
    } else {
      toast.success(tr('Релиз закрыт'));
    }
    emit('closed');
    emit('update:open', false);
  } catch (e) {
    const msg = e instanceof Error ? e.message : tr('Не удалось закрыть релиз');
    error.value = msg;
    toast.error(msg);
  } finally {
    saving.value = false;
  }
}

function optionLabel(opt: ReleaseTargetOption): string {
  const prefix = opt.projectName ? `${opt.projectName} · ` : '';
  const kind = opt.kind === 'milestones' ? tr(' (релиз)') : tr(' (бэклог/доска)');
  return `${prefix}${opt.name}${kind}`;
}

const targetSelectOptions = computed<Array<{ value: number | null; label: string }>>(() =>
  options.value.map((opt) => ({ value: opt.id, label: optionLabel(opt) })),
);

const releaseTargetSelectOptions = computed<Array<{ value: number | 'backlog'; label: string }>>(() => [
  ...releaseTargets.value.map((t) => ({ value: t.id as number | 'backlog', label: releaseTitle(t) })),
  { value: 'backlog' as const, label: tr('В бэклог проектов (по умолчанию)') },
]);

const perTaskReleaseOptions = computed<Array<{ value: number | null; label: string }>>(() =>
  releaseTargets.value.map((t) => ({ value: t.id, label: releaseTitle(t) })),
);

const ACTION_OPTIONS: ReadonlyArray<{ action: ReleaseCloseDecisionAction; label: string }> = [
  { action: 'next_release', label: tr('В следующий релиз') },
  { action: 'backlog', label: tr('В бэклог') },
  { action: 'drop', label: tr('Не делаем') },
];

function taskMeta(t: ReleaseOpenTask): string {
  return [t.key ?? `#${t.id}`, t.projectName ?? '', t.statusName ?? '', t.assigneeName ?? ''].filter(Boolean).join(' · ');
}
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="sm:max-w-[820px]" :description="tr('Решение по каждой незакрытой задаче при закрытии релиза')" data-test="release-close-dialog">
      <DialogHeader>
        <DialogTitle>{{ tr('Закрыть релиз «') }}{{ board.name }}»</DialogTitle>
      </DialogHeader>

      <div v-if="loading" class="flex items-center gap-2 py-4 text-sm text-muted-foreground" role="status">
        <Loader2 class="size-4 animate-spin" /> {{ tr('Проверяю открытые задачи релиза…') }} </div>

      <div v-else class="flex flex-col gap-3.5 text-sm">
        <Banner v-if="error" tone="danger">{{ error }}</Banner>

        <template v-if="tasks.length > 0">
          <div class="flex items-start gap-2 rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-xs text-status-warning-fg">
            <AlertTriangle class="mt-0.5 size-4 shrink-0 text-status-warning-icon" />
            <div class="space-y-1">
              <span> {{ tr('В релизе осталось') }} {{ totalOpenCount }} {{ tp(totalOpenCount, ['открытая задача', 'открытых задачи', 'открытых задач'], ['open task', 'open tasks']) }} {{ tr('— выберите решение по каждой: перенести в следующий релиз, вернуть в бэклог или отменить.') }} </span>
              <p v-if="isTruncated && hiddenOverflowCount > 0" class="font-medium" data-test="release-close-truncated-notice">
                {{ tr('Показаны первые {v0} из {v1}. Для остальных ({v2}) применится общее решение: {v3}.', { v0: tasks.length, v1: totalOpenCount, v2: hiddenOverflowCount, v3: bulkActionLabel }) }}
              </p>
            </div>
          </div>

          <div
            v-if="isTruncated && effectiveBulkAction === 'drop'"
            class="flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-md border border-border bg-muted/60 px-3 py-2"
            data-test="release-close-bulk-drop"
          >
            <div role="group" :aria-label="tr('Причина для остальных ({v0}):', { v0: hiddenOverflowCount })" class="flex flex-wrap items-center gap-1.5">
              <span class="mr-0.5 text-xs font-medium text-foreground">{{ tr('Причина для остальных ({v0}):', { v0: hiddenOverflowCount }) }}</span>
              <Button
                v-for="r in SPRINT_DROP_REASONS"
                :key="r.key"
                type="button"
                variant="outline"
                size="xs"
                :selected="bulkDropReason === r.key"
                :aria-pressed="bulkDropReason === r.key"
                class="h-auto min-h-7 rounded-full px-2.5 py-0.5 text-xs shadow-none motion-safe:active:translate-y-0"
                :class="bulkDropReason === r.key ? 'font-medium' : 'font-normal'"
                :data-test="`release-close-bulk-reason-${r.key}`"
                @click="pickBulkDropReason(r.key)"
              >
                {{ tr(r.label) }}
              </Button>
            </div>
            <Input
              v-model="bulkDropNote"
              maxlength="500"
              :aria-label="tr('Пояснение (необязательно)')"
              :placeholder="tr('Пояснение (необязательно)')"
              class="h-8 min-w-44 flex-1 text-xs"
              data-test="release-close-bulk-drop-note"
            />
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <template v-if="release">
                <span class="text-xs text-muted-foreground">{{ tr('Следующий релиз') }}</span>
                <DevSelect
                  v-if="releaseTargets.length > 0"
                  :model-value="nextRelease === '' ? 'backlog' : nextRelease"
                  :options="releaseTargetSelectOptions"
                  :aria-label="tr('Следующий релиз')"
                  data-test="release-next-select"
                  class="h-8 w-auto max-w-64 text-sm"
                  @update:model-value="(v) => { nextRelease = v; }"
                />
                <span v-else class="text-xs text-muted-foreground">{{ tr('других открытых релизов нет') }}</span>
              </template>
              <template v-else-if="needsBoardCarryover">
                <label for="release-carryover-target" class="text-xs font-medium text-muted-foreground"> {{ tr('Перенести в') }} </label>
                <DevSelect
                  v-if="options.length > 0"
                  id="release-carryover-target"
                  v-model="targetBoardId"
                  :options="targetSelectOptions"
                  :aria-label="tr('Перенести открытые задачи в')"
                  data-test="release-carryover-select"
                  class="h-8 w-auto max-w-72 text-sm"
                />
                <p v-else class="text-xs text-destructive"> {{ tr('Нет открытых релизов или досок для переноса. Создайте следующий релиз или выберите «В бэклог» / «Не делаем».') }} </p>
              </template>
            </div>

            <div class="flex flex-wrap items-center gap-1.5" role="group" :aria-label="tr('Массовое решение')">
              <span class="text-xs text-muted-foreground">{{ tr('Всем сразу:') }}</span>
              <Button
                type="button"
                size="sm"
                :variant="isTruncated && effectiveBulkAction === 'next_release' ? 'secondary' : 'ghost'"
                class="min-h-7 px-2 text-xs"
                :disabled="!hasNextTarget"
                data-test="release-close-all-next"
                @click="setAll('next_release')"
              > {{ tr('В следующий релиз') }} </Button>
              <Button
                type="button"
                size="sm"
                :variant="isTruncated && effectiveBulkAction === 'backlog' ? 'secondary' : 'ghost'"
                class="min-h-7 px-2 text-xs"
                data-test="release-close-all-backlog"
                @click="setAll('backlog')"
              > {{ tr('В бэклог') }} </Button>
              <Button
                type="button"
                size="sm"
                :variant="isTruncated && effectiveBulkAction === 'drop' ? 'secondary' : 'ghost'"
                class="min-h-7 px-2 text-xs"
                data-test="release-close-all-drop"
                @click="setAll('drop')"
              > {{ tr('Не делаем') }} </Button>
            </div>
          </div>

          <ul class="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border" data-test="release-close-tasks">
            <li
              v-for="t in tasks"
              :key="t.id"
              :data-test="`release-close-row-${t.id}`"
              class="px-3 py-2.5"
            >
              <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
                <div class="min-w-0 flex-1 basis-56">
                  <p class="break-words font-medium text-foreground">{{ t.title }}</p>
                  <p class="text-xs text-muted-foreground">{{ taskMeta(t) }}</p>
                </div>

                <div role="group" :aria-label="tr('Решение по задаче: {v0}', { v0: t.title })" class="flex flex-wrap items-center gap-1.5">
                  <Button
                    v-for="opt in ACTION_OPTIONS"
                    :key="opt.action"
                    type="button"
                    variant="outline"
                    size="xs"
                    :selected="choiceOf(t.id).action === opt.action"
                    :aria-pressed="choiceOf(t.id).action === opt.action"
                    :disabled="(opt.action === 'drop' && t.canChange === false) || (opt.action === 'next_release' && release != null && !hasNextTarget)"
                    :title="opt.action === 'drop' && t.canChange === false ? tr('Нет права отменять эту задачу') : undefined"
                    class="h-auto min-h-7 rounded-full px-2.5 py-0.5 text-xs shadow-none motion-safe:active:translate-y-0 disabled:pointer-events-auto disabled:cursor-not-allowed"
                    :class="choiceOf(t.id).action === opt.action ? 'font-medium' : 'font-normal'"
                    :data-test="`release-close-${opt.action}-${t.id}`"
                    @click="patchChoice(t.id, { action: opt.action })"
                  >
                    {{ opt.label }}
                  </Button>
                </div>
              </div>

              <div
                v-if="choiceOf(t.id).action === 'next_release' && release && releaseTargets.length > 1"
                class="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-muted/50 px-2.5 py-1.5"
              >
                <span class="text-xs text-muted-foreground">{{ tr('Целевой релиз:') }}</span>
                <DevSelect
                  :model-value="choiceOf(t.id).targetReleaseId ?? defaultNextReleaseId"
                  :options="perTaskReleaseOptions"
                  :aria-label="tr('Целевой релиз для {v0}', { v0: t.title })"
                  :data-test="`release-close-target-${t.id}`"
                  class="h-7 w-auto max-w-64 text-xs"
                  @update:model-value="(v) => patchChoice(t.id, { targetReleaseId: v })"
                />
              </div>

              <div
                v-if="choiceOf(t.id).action === 'drop'"
                class="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-md bg-muted/60 px-3 py-2"
                :data-test="`release-close-drop-panel-${t.id}`"
              >
                <div role="group" :aria-label="tr('Почему не делаем: {v0}', { v0: t.title })" class="flex flex-wrap items-center gap-1.5">
                  <span class="mr-0.5 text-xs font-medium text-foreground">{{ tr('Причина:') }}</span>
                  <Button
                    v-for="r in SPRINT_DROP_REASONS"
                    :key="r.key"
                    type="button"
                    variant="outline"
                    size="xs"
                    :selected="choiceOf(t.id).dropReason === r.key"
                    :aria-pressed="choiceOf(t.id).dropReason === r.key"
                    class="h-auto min-h-7 rounded-full px-2.5 py-0.5 text-xs shadow-none motion-safe:active:translate-y-0"
                    :class="choiceOf(t.id).dropReason === r.key ? 'font-medium' : 'font-normal'"
                    :data-test="`release-close-reason-${r.key}-${t.id}`"
                    @click="patchChoice(t.id, { dropReason: r.key })"
                  >
                    {{ tr(r.label) }}
                  </Button>
                </div>
                <Input
                  :model-value="choiceOf(t.id).dropNote"
                  maxlength="500"
                  :aria-label="tr('Пояснение: {v0}', { v0: t.title })"
                  :placeholder="tr('Пояснение (необязательно)')"
                  class="h-8 min-w-44 flex-1 text-xs"
                  :data-test="`release-close-note-${t.id}`"
                  @update:model-value="patchChoice(t.id, { dropNote: String($event) })"
                />
                <p v-if="(t.openChildren ?? 0) > 0" class="w-full text-xs text-muted-foreground"> {{ tr('Будет отменена вместе с открытыми подзадачами (') }}{{ t.openChildren }}{{ tr('). Вернуть из архива можно в любой момент.') }} </p>
              </div>
            </li>
          </ul>

          <div class="flex flex-wrap items-center gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs" data-test="release-close-summary">
            <span class="font-medium text-foreground">{{ tr('Итого по незакрытым:') }}</span>
            <DevTag tone="info">{{ tr('В следующий релиз:') }} {{ summaryCounts.nextCount }}</DevTag>
            <DevTag tone="neutral">{{ tr('В бэклог:') }} {{ summaryCounts.backlogCount }}</DevTag>
            <DevTag :tone="summaryCounts.dropCount > 0 ? 'warning' : 'neutral'">{{ tr('Не делаем:') }} {{ summaryCounts.dropCount }}</DevTag>
          </div>

          <p v-if="release" class="text-xs text-muted-foreground"> {{ tr('Незакрытых в релизе:') }} {{ release.openVisible }} {{ tr(RELEASE_SCOPE_NOTE) }}{{ tr('. Решения зафиксируются в карточке закрытого релиза.') }} </p>
        </template>

        <template v-else-if="openCount > 0">
          <div class="flex items-start gap-2 rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-xs text-status-warning-fg">
            <AlertTriangle class="mt-0.5 size-4 shrink-0 text-status-warning-icon" />
            <span>{{ tr('В релизе осталось') }} {{ openCount }} {{ tr('открытых задач — перенести их в другой релиз или бэклог') }}</span>
          </div>
          <div class="space-y-1">
            <label for="release-carryover-target" class="block text-xs font-medium"> {{ tr('Перенести открытые задачи в') }} </label>
            <DevSelect
              v-if="options.length > 0"
              id="release-carryover-target"
              v-model="targetBoardId"
              :options="targetSelectOptions"
              :aria-label="tr('Перенести открытые задачи в')"
              data-test="release-carryover-select"
              class="h-9 w-full text-sm"
            />
            <p v-else class="text-xs text-destructive"> {{ tr('Нет открытых релизов или досок для переноса. Создайте следующий релиз или доску бэклога заранее.') }} </p>
          </div>
        </template>

        <p v-else class="text-muted-foreground">
          {{ release ? tr('На доске релиза незакрытых карточек нет.') : tr('Все задачи релиза закрыты.') }} {{ tr('После закрытия итог зафиксируется, и редактирование доски станет недоступно.') }} </p>

        <fieldset v-if="release && tasks.length === 0" class="space-y-1.5 border-t border-border pt-3" data-test="release-next">
          <legend class="float-left mb-1.5 w-full text-xs font-medium">{{ tr('Куда перейдут незакрытые задачи проектов') }}</legend>
          <label v-for="t in release.targets" :key="t.id" class="clear-left flex min-h-6 cursor-pointer items-center gap-2">
            <input v-model="nextRelease" type="radio" name="release-next" class="accent-primary" :value="t.id" :data-test="`release-next-${t.id}`" />
            <span class="min-w-0 truncate">{{ tr('В релиз «') }}{{ releaseTitle(t) }}»</span>
          </label>
          <label class="clear-left flex min-h-6 cursor-pointer items-center gap-2">
            <input v-model="nextRelease" type="radio" name="release-next" class="accent-primary" value="backlog" data-test="release-next-backlog" />
            <span>{{ tr('В бэклог своих проектов') }}</span>
          </label>
          <p class="text-xs text-muted-foreground">{{ tr('Незакрытых в релизе:') }} {{ release.openVisible }} {{ tr(RELEASE_SCOPE_NOTE) }}{{ tr('. Сами задачи не меняются.') }}</p>
        </fieldset>
      </div>

      <DialogFooter class="items-center">
        <p v-if="problem && !loading" class="mr-auto text-xs text-muted-foreground" role="status" data-test="release-close-problem">
          {{ problem }}
        </p>
        <Button type="button" variant="ghost" size="default" :disabled="saving" @click="emit('update:open', false)">{{ tr('Отмена') }}</Button>
        <Button type="button" variant="default" size="default" data-test="release-close-submit" :disabled="!canSubmit" @click="submit">
          {{ saving ? tr('Закрываем…') : (summaryCounts.nextCount > 0 || (tasks.length === 0 && openCount > 0) ? tr('Перенести и закрыть релиз') : tr('Закрыть релиз')) }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
