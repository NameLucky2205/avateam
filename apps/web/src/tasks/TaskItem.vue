<script setup lang="ts">
import { computed, ref } from 'vue';
import { Check, CalendarDays, Star, ListChecks, CornerUpRight, Flag, Clock } from '@/components/icons';
import { Button } from '@/components/ui/button';
import CompletionBurst from './CompletionBurst.vue';
import {
  priorityOf, priorityDef, tagsOf, tagColor, isFavorite, isSomeday, checklistProgress, type TaskRow,
} from './task-meta';
import { t } from '@/i18n';

const props = defineProps<{
  task: TaskRow;
  done: boolean;
  dueChip: { label: string; overdue: boolean } | null;
  active?: boolean;      // подсвечена клавиатурной навигацией
  depth?: number;        // уровень вложенности (подзадача)
}>();
const emit = defineEmits<{
  (e: 'toggle'): void;
  (e: 'open'): void;
  (e: 'star'): void;     // в избранное / из избранного
  (e: 'snooze'): void;   // перенести срок на завтра
  (e: 'someday'): void;  // отложить в «Когда-нибудь» / вернуть в работу
}>();

const bursting = ref(false);
const prio = computed(() => priorityDef(priorityOf(props.task)));
const tags = computed(() => tagsOf(props.task));
// Исполнители: у импортированных из Planfix задач системное поле пусто, а имена
// лежат в data._planfixAssignees. Без запасного источника строка выглядела
// «ничьей» — непонятно, кто задачу ведёт.
const assignees = computed(() => {
  const own = props.task.assignees ?? [];
  if (own.length) return own.map((a) => ({ id: String(a.id), name: a.name }));
  const raw = (props.task.data as Record<string, unknown> | undefined)?._planfixAssignees;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((name, i) => ({ id: `pf${i}`, name }));
});

/** Имя первого исполнителя — показываем текстом: инициалов в кружке мало. */
const leadName = computed(() => assignees.value[0]?.name ?? '');
const starred = computed(() => isFavorite(props.task));
const someday = computed(() => isSomeday(props.task));
const checklist = computed(() => checklistProgress(props.task));

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('');
}

function onCheck() {
  if (!props.done) bursting.value = true; // празднуем только при переходе в «выполнено»
  emit('toggle');
}

const hasMeta = computed(
  () => !!props.dueChip || !!prio.value || tags.value.length > 0 || assignees.value.length > 0 || !props.done
    || !!checklist.value || (!props.done && !!props.task.statusName),
);
</script>

<template>
  <div
    role="button"
    tabindex="0"
    :aria-label="task.title || t('(без названия)')"
    class="group relative flex cursor-pointer items-start gap-3 rounded-lg py-2.5 pr-2 transition-colors outline-none focus-visible:focus-ring"
    :class="[
      active ? 'bg-primary/10 ring-1 ring-inset ring-primary/30' : 'hover:bg-row-hover',
      depth ? '' : 'pl-3',
    ]"
    :style="depth ? { paddingLeft: `${12 + depth * 22}px` } : undefined"
    @click="emit('open')"
    @keydown.enter.self.prevent="emit('open')"
    @keydown.space.self.prevent="emit('open')"
  >
    <!-- полоска приоритета -->
    <span
      v-if="prio && !done"
      class="absolute inset-y-1.5 left-0 w-0.5 rounded-full"
      :class="prio.dot"
    ></span>

    <!-- чекбокс с фейерверком -->
    <div class="relative shrink-0">
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        class="size-6 rounded-full border-2 p-0 active:scale-95 [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :class="done
          ? 'border-primary bg-primary enabled:aria-[pressed=true]:border-primary enabled:aria-[pressed=true]:bg-primary enabled:aria-[pressed=true]:text-primary-foreground enabled:aria-[pressed=true]:hover:bg-primary-hover'
          : 'border-control hover:border-primary hover:bg-primary/5'"
        :aria-pressed="done"
        :aria-label="done ? t('Вернуть в работу') : t('Выполнить')"
        :title="done ? t('Вернуть в работу') : t('Выполнить')"
        @click.stop="onCheck"
      >
        <Check
          class="size-3.5 transition-opacity"
          :class="done ? 'text-primary-foreground opacity-100' : 'text-primary opacity-0 group-hover:opacity-40'"
        />
      </Button>
      <CompletionBurst v-if="bursting" @done="bursting = false" />
    </div>

    <!-- контент -->
    <div class="min-w-0 flex-1">
      <!-- Длинное название переносится даже без пробелов и обрезается тремя
           строками (целиком — в подсказке): строка в 300 символов уводила
           мета-строку за край и давала прокрутку всей страницы (жучок №183). -->
      <Button
        type="button"
        variant="ghost"
        class="h-auto min-h-6 max-w-full justify-start rounded-sm p-0 text-left text-sm font-normal leading-snug whitespace-normal [overflow-wrap:anywhere] hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
        :class="done ? 'text-muted-foreground line-through' : 'text-foreground hover:text-primary'"
        :title="(task.title ?? '').length > 120 ? task.title : undefined"
        @click.stop="emit('open')"
      ><span class="line-clamp-3">{{ task.title || t('(без названия)') }}</span></Button>

      <div v-if="hasMeta" class="mt-1 flex flex-wrap items-center gap-1.5">
        <span
          v-if="dueChip"
          class="inline-flex items-center gap-1 text-xs"
          :class="dueChip.overdue ? 'font-medium text-status-danger-fg' : 'text-muted-foreground'"
        >
          <CalendarDays class="size-3" /> {{ dueChip.label }}
        </span>
        <!-- Приоритет словами: полоска слева в два пикселя незаметна, и
             распознанное «!важно» выглядело потерянным (жучок №164). -->
        <span
          v-if="prio && !done"
          class="inline-flex items-center gap-0.5 text-xs font-medium"
          :class="prio.text"
          :title="t('Приоритет: {v0}', { v0: prio.label.toLowerCase() })"
        ><Flag class="size-3" /> {{ prio.label }}</span>
        <span
          v-for="t in tags" :key="t"
          class="rounded-full px-1.5 py-0.5 text-xs font-medium leading-none"
          :class="tagColor(t)"
        >#{{ t }}</span>
        <span
          v-if="!done && task.statusName && task.statusKey !== 'new'"
          class="inline-flex items-center gap-1 text-xs text-muted-foreground"
        >
          <span class="size-1.5 rounded-full" :style="{ background: task.statusColor || '#999' }"></span>
          {{ task.statusName }}
        </span>
        <span
          v-if="checklist"
          class="inline-flex items-center gap-1 text-xs"
          :class="checklist.done === checklist.total ? 'text-status-success-fg' : 'text-muted-foreground'"
          :title="t('Чек-лист: {v0} из {v1}', { v0: checklist.done, v1: checklist.total })"
        >
          <ListChecks class="size-3" /> {{ checklist.done }}/{{ checklist.total }}
        </span>
        <!-- кто ведёт задачу: имя текстом + кружки остальных исполнителей -->
        <span v-if="leadName" class="flex items-center gap-1 text-xs text-muted-foreground">
          <span
            class="grid size-6 shrink-0 place-items-center rounded-full bg-secondary text-xs font-semibold text-secondary-foreground ring-1 ring-background"
            :title="leadName"
          >{{ initials(leadName) }}</span>
          <span class="max-w-40 truncate">{{ leadName }}</span>
          <span
            v-if="assignees.length > 1"
            class="rounded bg-muted px-1 text-xs tabular-nums"
            :title="assignees.map((a) => a.name).join(', ')"
          >+{{ assignees.length - 1 }}</span>
        </span>
        <span v-else class="text-xs text-muted-foreground">{{ t('без исполнителя') }}</span>
      </div>
    </div>

    <!-- быстрые действия: видны при наведении/фокусе/активной строке -->
    <div
      class="flex shrink-0 items-center gap-0.5 transition-opacity"
      :class="starred || someday || active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'"
    >
      <Button
        v-if="!done"
        type="button"
        variant="ghost"
        size="icon-xs"
        class="text-muted-foreground hover:text-foreground"
        :title="t('Перенести на завтра')"
        :aria-label="t('Перенести на завтра')"
        @click.stop="emit('snooze')"
      ><CornerUpRight class="size-4" /></Button>
      <Button
        v-if="!done"
        type="button"
        variant="ghost"
        size="icon-xs"
        :selected="someday"
        :class="someday ? '' : 'text-muted-foreground hover:text-foreground'"
        :title="someday ? t('Вернуть из «Когда-нибудь»') : t('Отложить в «Когда-нибудь»')"
        :aria-label="someday ? t('Вернуть из «Когда-нибудь»') : t('Отложить в «Когда-нибудь»')"
        :aria-pressed="someday"
        @click.stop="emit('someday')"
      ><Clock class="size-4" /></Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        :class="starred ? 'text-status-warning-icon enabled:aria-[pressed=true]:border-transparent enabled:aria-[pressed=true]:bg-transparent enabled:aria-[pressed=true]:text-status-warning-icon enabled:aria-[pressed=true]:hover:bg-surface-hover' : 'text-muted-foreground hover:text-foreground'"
        :title="starred ? t('Убрать из избранного') : t('В избранное')"
        :aria-label="starred ? t('Убрать из избранного') : t('В избранное')"
        :aria-pressed="starred"
        @click.stop="emit('star')"
      ><Star class="size-4" :fill="starred ? 'currentColor' : 'none'" /></Button>
    </div>
  </div>
</template>
