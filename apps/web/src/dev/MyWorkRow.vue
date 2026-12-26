<script setup lang="ts">
// Строка задачи на «Моей работе»: что, на каком шаге, в какой релиз и к какому сроку, оценка.
// Одна и та же в блоках и в списке под ними (GitLab #388).
import { computed } from 'vue';
import type { WorkTask } from '../api/dev-my-work';
import { CheckCircle2, Circle } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { overdueDays } from './board-colors';
import { boardCardKey, boardNumberTitle } from './board-cards';
import { boardProjectKey } from './board-git';
import DevTag from './DevTag.vue';
import PriorityMark from './PriorityMark.vue';
import { compactDayWithYear } from './dev-dates';
import { estimateTooltip, formatEstimate } from './estimate-scale';
import { stepLabel } from './my-work';
import { t } from '@/i18n';

const props = defineProps<{
  task: WorkTask;
  /** Показать кружок «Выполнить». */
  completable?: boolean;
  completing?: boolean;
  /** Подпись кнопки справа; без неё строка открывается щелчком. */
  action?: string;
  /** Подробности второй строкой вместо колонки: доска, проект, исполнитель. */
  note?: string;
  /** Чем дополнить подсказку шага: колонка, когда она расходится со статусом. */
  stepHint?: string;
  /** Что нужно от смотрящего: «на проде — проверьте и закройте». */
  need?: string;
  /** Место под оценку: в списке без единой оценки его нет вовсе. */
  estimates?: boolean;
}>();
const emit = defineEmits<{ (e: 'open'): void; (e: 'act', event: MouseEvent): void; (e: 'complete', event: MouseEvent): void }>();

const closed = computed(() => props.task.statusActive === false);
const overdue = computed(() => !closed.value && overdueDays(props.task.dueAt) > 0);
const estimate = computed(() => formatEstimate(props.task.estimate, props.task.estimateScale));
const last = computed(() => props.task.path.current === props.task.path.steps.length - 1);
const blockers = computed(() => props.task.blockedBy.map((b) => b.key).join(', '));
</script>

<template>
  <article
    class="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 border-t border-border/60 py-2.5 pr-4 text-sm transition-colors first:border-t-0 hover:bg-muted/50 focus-visible:focus-ring"
    :class="[completable ? 'pl-4' : 'pl-1', estimates ? '@2xl:grid-cols-[auto_minmax(0,1fr)_9.5rem_8rem_3.5rem_7rem]' : '@2xl:grid-cols-[auto_minmax(0,1fr)_9.5rem_8rem_7rem]']"
    role="button"
    tabindex="0"
    @keydown.enter.self.prevent="emit('open')"
    @keydown.space.self.prevent="emit('open')"
    @click="emit('open')"
  >
    <Button
      v-if="completable"
      type="button"
      variant="ghost"
      size="icon-xs"
      class="group/done size-6 shrink-0 rounded-full disabled:pointer-events-auto motion-safe:active:translate-y-0"
      :title="closed ? t('Выполнена') : t('Выполнить задачу')"
      :aria-label="closed ? t('Выполнена') : t('Выполнить задачу')"
      :disabled="completing || closed"
      @click.stop="emit('complete', $event)"
    >
      <CheckCircle2 v-if="closed" class="size-4 text-status-success-fg" />
      <Circle v-else class="size-4 text-muted-foreground transition-colors group-enabled/done:group-hover/done:text-status-success-fg" />
    </Button>
    <span v-else class="size-0" aria-hidden="true"></span>

    <div class="min-w-0">
      <p class="break-words font-medium leading-snug @2xl:line-clamp-2" :title="task.title" :class="closed ? 'text-muted-foreground line-through' : ''">
        {{ task.title }}
      </p>
      <p class="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
        <PriorityMark :priority="task.priority" />
        <span class="tabular-nums" :title="boardNumberTitle(task.seq, task.id)">{{ boardCardKey(task.seq, task.id, boardProjectKey(task.boardId)) }}</span>
        <span v-if="note ?? task.columnName" class="min-w-0 break-words">· {{ note ?? task.columnName }}</span>
        <DevTag small v-if="need" tone="warning" data-test="work-need">{{ need }}</DevTag>
        <DevTag
          small
          v-if="task.returned"
          tone="warning"
          data-test="work-returned"
          :title="task.returnReason?.note || task.returnReason?.label || undefined"
        >{{ t('вернули с проверки') }}{{ task.returnReason ? ` · ${task.returnReason.label}` : '' }}</DevTag>
        <DevTag small v-if="blockers" tone="danger" :title="task.blockedBy.map((b) => `${b.key} — ${b.title}`).join('\n')">{{ t('ждёт') }} {{ blockers }}</DevTag>
      </p>
    </div>

    <!-- Шаг пути -->
    <div class="col-start-2 row-start-2 min-w-0 @2xl:col-start-auto @2xl:row-start-auto" data-test="work-path">
      <div class="flex gap-0.5" aria-hidden="true">
        <span
          v-for="(step, index) in task.path.steps" :key="step" class="h-1 min-w-2 flex-1 rounded-full" :title="step"
          :class="index > task.path.current ? 'bg-muted' : last ? 'bg-status-success-icon' : blockers ? 'bg-status-warning-icon' : 'bg-primary'"
        ></span>
      </div>
      <p class="mt-1 truncate text-xs text-muted-foreground" :title="[stepHint, task.path.steps.join(' → ')].filter(Boolean).join('\n')" data-test="work-step">{{ stepLabel(task) }}</p>
    </div>

    <!-- Релиз и срок -->
    <div class="col-start-2 row-start-3 flex min-w-0 flex-wrap gap-x-2 text-xs text-muted-foreground @2xl:col-start-auto @2xl:row-start-auto @2xl:block">
      <p v-if="task.release" class="truncate font-medium text-foreground" :title="t('Релиз: {v0}', { v0: task.release.title })">{{ task.release.title }}</p>
      <p v-if="task.dueAt" :class="overdue ? 'font-semibold text-destructive' : ''" data-test="work-due">{{ t('до') }} {{ compactDayWithYear(task.dueAt) }}</p>
      <p v-else-if="!task.release">{{ t('без срока') }}</p>
    </div>

    <span
      v-if="estimates || estimate"
      class="col-start-3 row-start-1 whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground @2xl:col-start-auto @2xl:row-start-auto"
      :title="estimate ? estimateTooltip(task.estimate, task.estimateScale) : undefined"
    >{{ !estimate ? '' : task.estimateScale === 'tshirt' ? estimate : t('{v0} оч.', { v0: estimate }) }}</span>

    <Button
      v-if="action" type="button" variant="outline" size="sm"
      class="col-start-2 row-start-4 justify-self-start @2xl:col-start-auto @2xl:row-start-auto @2xl:justify-self-end"
      :disabled="completing"
      @click.stop="emit('act', $event)"
    >{{ action }}</Button>
    <span v-else class="hidden @2xl:block" aria-hidden="true"></span>
  </article>
</template>
