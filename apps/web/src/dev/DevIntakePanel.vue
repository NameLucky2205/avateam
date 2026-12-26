<script setup lang="ts">
// Правая панель «Разбор задачи» во входящих разработки: что случилось, что будет
// после «Принять» (проект, доска, серьёзность, компонент), возможные дубли и действия.
import { computed } from 'vue';
import type { Board, BoardColumn, IntakeDuplicateHint, IntakeItem, IntakeTab, Person } from '../api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Check, ExternalLink, GitMerge } from '@/components/icons';
import { personLabel } from '../lib/people';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import { severityTone, typeMark } from './dev-tones';
import {
  relativeAge,
  SEVERITY_OPTIONS,
  severityLabel,
  shortDate,
  type AcceptForm,
} from './intake-rows';
import { t } from '@/i18n';

export interface PanelHint {
  hint: IntakeDuplicateHint;
  /** Ключ задачи-подсказки для показа: «ERP-377». */
  key: string;
  /** Кто закроется при склейке и куда всё перейдёт. */
  sourceId: number;
  targetId: number;
  sourceKey: string;
  targetKey: string;
}

const props = defineProps<{
  item: IntakeItem;
  tab: IntakeTab;
  projects: ReadonlyArray<{ id: number; name: string }>;
  boards: readonly Board[];
  /** Все открытые доски — чтобы понять, одна ли доска у проекта. */
  allBoards: readonly Board[];
  columns: readonly BoardColumn[];
  assignees: readonly Person[];
  hints: readonly PanelHint[];
  busy: boolean;
  accepting: boolean;
}>();

const form = defineModel<AcceptForm>('form', { required: true });

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'accept', event: MouseEvent): void;
  (e: 'quick-merge', hint: PanelHint): void;
  (e: 'merge'): void;
  (e: 'snooze'): void;
  (e: 'reject'): void;
  (e: 'project-change'): void;
  (e: 'board-change'): void;
}>();

/** Принятие проект задачи не меняет — говорим об этом там, где форма намекает на обратное. */
const projectNote = computed(() => {
  if (form.value.boardId == null) return t('Без доски проект задачи не меняется.');
  const board = props.boards.find((b) => b.id === form.value.boardId);
  if (!board || board.projectId == null || board.projectId === props.item.projectId) return '';
  return props.item.projectId == null
    ? t('Задача встанет на эту доску; проект в самой задаче останется пустым.')
    : t('Задача встанет на доску другого проекта; её проект останется «{v0}».', { v0: props.item.projectName ?? `#${props.item.projectId}` });
});

const type = computed(() => typeMark(props.item.labels));
const severity = computed(() => severityLabel(props.item.severity));
const sourceLabel = computed(() => {
  if (props.item.authorKind === 'agent') return t('от агента');
  if (props.item.authorKind === 'integration') return t('из GitLab');
  return t('от человека');
});
const opened = computed(() => {
  const age = relativeAge(props.item.createdAt);
  return /(мин|ч|дн)$/.test(age) ? t('заведена {v0} назад', { v0: age }) : t('заведена {v0}', { v0: age });
});
const currentAssignees = computed(() => props.item.assignees.map((a) => a.name).join(', '));
const targetColumn = computed(() => props.columns.find((c) => c.id === form.value.columnId) ?? null);
/** Поле «Куда»: третье состояние «не выбрано» — не то же, что «без доски». */
const PENDING = -1;
const boardChoice = computed<number | null>({
  get: () => (form.value.needsBoard ? PENDING : form.value.boardId),
  set: (v) => {
    form.value.boardId = v;
    form.value.needsBoard = false;
  },
});
const targetBoard = computed(() => props.boards.find((b) => b.id === form.value.boardId) ?? null);
const acceptLabel = computed(() => {
  if (props.accepting) return t('Подождите…');
  if (form.value.needsBoard) return t('Выберите доску');
  const board = targetBoard.value;
  if (!board) return t('Принять без доски');
  const where = !targetColumn.value || targetColumn.value.stage === 'backlog'
    ? t('Принять в бэклог')
    : t('Принять в «{v0}»', { v0: targetColumn.value.name });
  // У проекта несколько досок — кнопка называет, в какую именно уйдёт задача.
  const siblings = props.allBoards.filter((b) => b.projectId === board.projectId).length;
  return siblings > 1 ? `${where} · ${board.name}` : where;
});
const topHint = computed(() => props.hints[0] ?? null);

const projectOptions = computed(() => [
  { value: null, label: t('Все проекты') },
  ...props.projects.map((p) => ({ value: p.id, label: p.name })),
]);
const boardOptions = computed(() => [
  { value: null, label: t('Без размещения на доске') },
  ...props.boards.map((b) => ({ value: b.id, label: b.projectName ? `${b.name} · ${b.projectName}` : b.name })),
]);
const columnOptions = computed(() => props.columns.map((c) => ({ value: c.id, label: c.name })));
const assigneeOptions = computed(() => [
  { value: null, label: t('Не менять') },
  ...props.assignees.map((u) => ({ value: u.id, label: personLabel(u) })),
]);
</script>

<template>
  <aside
    data-test="intake-panel"
    :aria-label="t('Разбор задачи')"
    class="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-card p-5 lg:gap-3 lg:py-4"
  >
    <header class="flex min-w-0 flex-col gap-2">
      <p class="flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
        <span>{{ item.authorName ?? t('Автор не указан') }}</span>
        <template v-if="item.gitIssueUrl || item.gitIssueIid != null">
          <span aria-hidden="true">·</span>
          <a
            :href="item.gitIssueUrl ?? undefined"
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center gap-1 hover:text-foreground hover:underline"
            :title="t('Открыть задачу в GitLab')"
          >
            {{ item.gitRepoPath ?? 'GitLab' }} #{{ item.gitIssueIid ?? '' }}
            <ExternalLink class="size-3" />
          </a>
        </template>
        <span aria-hidden="true">·</span>
        <span>{{ opened }}</span>
      </p>
      <Button
        type="button"
        variant="link"
        size="sm"
        class="h-auto w-full min-w-0 justify-start p-0 text-left text-lg font-semibold leading-snug whitespace-normal break-words [overflow-wrap:anywhere] text-foreground"
        :title="t('Открыть карточку задачи')"
        @click="emit('open-record', item.id)"
      >
        {{ item.title }}
      </Button>
      <div class="flex flex-wrap items-center gap-1.5">
        <DevTag v-if="type" :tone="type.tone">{{ type.label }}</DevTag>
        <DevTag v-if="severity" v-bind="severityTone(item.severity)">{{ severity }}</DevTag>
        <DevTag tone="neutral">{{ sourceLabel }}</DevTag>
      </div>
    </header>

    <section class="flex min-w-0 flex-col gap-2">
      <h3 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Что случилось') }}</h3>
      <p v-if="item.excerpt" class="min-w-0 line-clamp-6 break-words [overflow-wrap:anywhere] whitespace-pre-line text-sm text-foreground">{{ item.excerpt }}</p>
      <p v-else class="text-sm text-muted-foreground">{{ t('Описания нет — откройте карточку задачи, чтобы дополнить.') }}</p>
    </section>

    <section class="flex flex-col gap-2">
      <h3 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('После «Принять» · можно поменять') }}</h3>
      <div class="grid grid-cols-[110px_minmax(0,1fr)] items-center gap-x-3 gap-y-2 text-sm">
        <label for="intake-f-project" class="text-muted-foreground">{{ t('Проект') }}</label>
        <DevSelect
          id="intake-f-project"
          v-model="form.projectId"
          data-test="accept-project"
          :options="projectOptions"
          @change="emit('project-change')"
        />

        <label for="intake-f-board" class="text-muted-foreground">{{ t('Куда') }}</label>
        <DevSelect
          id="intake-f-board"
          v-model="boardChoice"
          data-test="accept-board"
          :options="boardOptions"
          :placeholder="t('Выберите доску')"
          :class="form.needsBoard ? 'border-status-warning-icon' : ''"
          :aria-required="form.needsBoard ? 'true' : undefined"
          :aria-describedby="form.needsBoard ? 'intake-f-board-ask' : undefined"
          @change="emit('board-change')"
        />
        <p
          v-if="form.needsBoard"
          id="intake-f-board-ask"
          data-test="accept-board-ask"
          class="col-start-2 text-xs text-status-warning-fg"
        >
          {{ boards.some((b) => b.projectId === item.projectId)
            ? t('У проекта несколько досок — выберите, куда принять. Выбор запомнится.')
            : t('У задачи нет своей доски — выберите, куда принять.') }}
        </p>
        <p v-else-if="projectNote" data-test="accept-project-note" class="col-start-2 text-xs text-muted-foreground">
          {{ projectNote }}
        </p>

        <template v-if="columns.length > 0">
          <label for="intake-f-column" class="text-muted-foreground">{{ t('Колонка') }}</label>
          <DevSelect id="intake-f-column" v-model="form.columnId" data-test="accept-column" :options="columnOptions" />
        </template>

        <label for="intake-f-severity" class="text-muted-foreground">{{ t('Серьёзность') }}</label>
        <DevSelect id="intake-f-severity" v-model="form.severity" data-test="accept-severity" :options="SEVERITY_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))" />

        <label for="intake-f-area" class="text-muted-foreground">{{ t('Компонент') }}</label>
        <Input
          id="intake-f-area"
          v-model="form.area"
          data-test="accept-area"
          type="text"
          maxlength="120"
          :placeholder="t('billing, api, почта…')"
          class="h-8"
        />

        <label for="intake-f-assignee" class="text-muted-foreground">{{ t('Исполнитель') }}</label>
        <div class="flex min-w-0 flex-col gap-0.5">
          <DevSelect id="intake-f-assignee" v-model="form.assigneeId" data-test="accept-assignee" :options="assigneeOptions" />
          <span v-if="currentAssignees" class="truncate text-xs text-muted-foreground">{{ t('Исполнитель:') }} {{ currentAssignees }}</span>
        </div>

        <label for="intake-f-reason" class="self-start pt-1.5 text-muted-foreground">{{ t('Комментарий') }}</label>
        <Textarea
          id="intake-f-reason"
          v-model="form.reason"
          data-test="accept-reason"
          rows="1"
          maxlength="4000"
          :placeholder="t('Контекст разбора — по желанию')"
          class="min-h-0"
        />
      </div>
      <p v-if="item.snoozedUntil || item.waitAuthorReply" class="text-xs text-status-warning-fg"> {{ t('Отложена') }}<template v-if="item.snoozedUntil"> {{ t('до') }} {{ shortDate(item.snoozedUntil) }}</template><template v-if="item.waitAuthorReply"> {{ t('· до ответа автора') }}</template>
      </p>
    </section>

    <section v-if="hints.length > 0" class="flex flex-col gap-2" :data-test="`intake-dup-banner-${item.id}`">
      <h3 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Возможные дубли') }}</h3>
      <div class="flex flex-col gap-1.5 rounded-md bg-status-warning-bg p-3 text-sm">
        <p v-for="h in hints" :key="h.hint.id" class="min-w-0 break-words [overflow-wrap:anywhere] text-status-warning-fg">
          <Button type="button" variant="link" size="xs" class="inline h-auto p-0 text-sm font-semibold text-current underline" @click="emit('open-record', h.hint.id)">{{ h.key }}</Button>
          «{{ h.hint.title }}{{ t('» · совпадение') }} {{ h.hint.similarityPct }}%
        </p>
        <p v-if="topHint" class="text-xs text-muted-foreground"> {{ t('Склеить:') }} {{ topHint.sourceKey }} {{ t('закроется как дубль') }} {{ topHint.targetKey }} {{ t('— вложения, наблюдатели, связи и ссылка на GitLab перейдут в') }} {{ topHint.targetKey }}.
        </p>
      </div>
    </section>

    <section class="flex flex-col gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="default"
          size="sm"
          data-test="accept-submit"
          :disabled="accepting || busy"
          @click="emit('accept', $event)"
        >
          <Check /> {{ acceptLabel }}
        </Button>
        <Button
          v-if="topHint"
          type="button"
          size="sm"
          variant="outline"
          :data-test="`intake-quick-merge-${item.id}`"
          :disabled="busy"
          @click="emit('quick-merge', topHint)"
        >
          <GitMerge /> {{ t('Склеить с') }} {{ topHint.key }}
        </Button>
      </div>
      <div class="flex flex-wrap items-center gap-1">
        <Button type="button" size="sm" variant="ghost" :data-test="`intake-snooze-${item.id}`" :disabled="busy" @click="emit('snooze')">
          {{ tab === 'snoozed' ? t('Отложить иначе') : t('Отложить') }}
        </Button>
        <Button type="button" size="sm" variant="ghost" :data-test="`intake-merge-${item.id}`" :disabled="busy" @click="emit('merge')">
          {{ topHint ? t('Склеить с другой…') : t('Склеить дубль…') }}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          class="text-destructive hover:text-destructive"
          :data-test="`intake-reject-${item.id}`"
          :disabled="busy"
          @click="emit('reject')"
        > {{ t('Отклонить') }} </Button>
      </div>
      <p data-test="intake-keys-hint" class="text-xs text-muted-foreground"> {{ t('A — принять · S — отложить на 2 недели · D — склеить с дублем · X — отклонить с причиной') }} </p>
    </section>
  </aside>
</template>
