<script setup lang="ts">
// Строка человека на «Людях и загрузке»: взято из ёмкости, чем занят и что из этого
// следует. По нажатию — его задачи спринта с передачей другому (GitLab #395).
import { computed } from 'vue';
import { Button } from '@/components/ui/button';
import { ChevronDown } from '@/components/icons';
import type { LoadTask } from '../api';
import { barOf, isOpen, points, rolesText, rowNotes, sprintTitle, stateMark, unitText, valueOf, type LoadRow, type LoadView } from './people-load';
import DevTag from './DevTag.vue';
import LoadAssignMenu from './LoadAssignMenu.vue';
import PersonAvatar from './PersonAvatar.vue';
import { t as tr } from '@/i18n';

const props = defineProps<{
  row: LoadRow;
  view: LoadView;
  scale: number;
  colors: ReadonlyMap<string, string>;
  open: boolean;
  busyId: number | null;
}>();
const emit = defineEmits<{
  (e: 'toggle'): void;
  (e: 'open-record', id: number): void;
  (e: 'move', task: LoadTask, toUserId: number): void;
  (e: 'capacity'): void;
}>();

const bar = computed(() => barOf(props.row, props.scale));
const mark = computed(() => stateMark(props.row, props.view.unit));
const openTasks = computed(() => [...props.row.tasks.filter(isOpen)].sort((a, b) => Number(b.active) - Number(a.active) || valueOf(b, props.view.unit) - valueOf(a, props.view.unit)));
const doneTasks = computed(() => props.row.tasks.filter((t) => t.done));
const sprints = computed(() => new Map(props.view.sums.map((s) => [s.sprint.key, sprintTitle(s.sprint)])));
const barLabel = computed(() => tr('Взято {v0} из {v1}: {v2}', {
  v0: unitText(props.row.taken, props.view.unit),
  v1: points(props.row.capacity),
  v2: props.row.products.map((p) => `${p.name} ${points(p.value)}`).join(', ') || tr('ничего'),
}));
</script>

<template>
  <li class="border-t border-border/60 first:border-t-0 @3xl:first:border-t" :data-test="`load-row-${row.person.userId}`" :data-state="row.state">
    <div class="load-grid px-4 py-3 transition-colors hover:bg-accent/40">
      <PersonAvatar :name="row.person.name" :kind="row.person.kind === 'agent' ? 'agent' : 'person'" class="size-8 text-xs [grid-area:face]" />
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="block h-auto w-full min-w-0 whitespace-normal rounded border-0 p-0 text-left font-normal hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0 [grid-area:who]"
        :title="row.person.name"
        :aria-expanded="open"
        @click="emit('toggle')"
      >
        <span class="line-clamp-2 break-words text-sm">{{ row.person.name }}</span>
        <span class="block truncate text-xs text-muted-foreground">{{ rolesText(row.person) }}</span>
      </Button>
      <div class="relative h-[18px] [grid-area:bar]" role="img" :aria-label="barLabel" :title="barLabel">
        <template v-if="row.capacity || row.taken">
          <span class="absolute left-0 top-1 h-2.5 rounded-xs bg-foreground/10" :style="{ width: `${bar.capacity}%` }" />
          <span
            v-for="(p, i) in bar.pieces" :key="i" class="absolute top-1 h-2.5 rounded-xs border-r border-surface-card"
            :class="p.over && 'bg-destructive'" :data-over="p.over || undefined"
            :style="{ left: `${p.left}%`, width: `${p.width}%`, ...(p.over ? {} : { backgroundColor: colors.get(p.key) }) }"
          />
          <span class="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-[var(--color-border-strong)]" :style="{ left: `${bar.capacity}%` }" />
        </template>
        <span v-else class="text-muted-foreground" aria-hidden="true">—</span>
      </div>
      <p class="self-start whitespace-nowrap text-right text-sm tabular-nums [grid-area:sum] @3xl:self-center @3xl:text-left">{{ points(row.taken) }} {{ tr('из') }} {{ points(row.capacity) }}</p>
      <div class="min-w-0 text-xs [grid-area:now]">
        <Button
          v-if="row.now"
          type="button"
          variant="link"
          size="xs"
          class="h-auto max-w-full justify-start whitespace-normal rounded border-0 p-0 text-left text-xs font-normal text-foreground/90"
          :title="row.now.title"
          @click="emit('open-record', row.now.id)"
        ><span class="line-clamp-2 break-words @3xl:line-clamp-1">{{ row.now.key }} · {{ row.now.title }}</span></Button>
        <p v-else class="text-muted-foreground">{{ openTasks.length ? tr('Пока ничего не начато') : row.tasks.length ? tr('Всё взятое сделано') : tr('Задач в спринте нет') }}</p>
        <p v-if="rowNotes(row).length" class="mt-0.5 line-clamp-2 text-muted-foreground @3xl:line-clamp-1" :title="rowNotes(row).join(' · ')">{{ rowNotes(row).join(' · ') }}</p>
      </div>
      <div class="[grid-area:mark]"><DevTag :tone="mark.tone" :title="mark.title">{{ mark.label }}</DevTag></div>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        class="rounded-md text-muted-foreground hover:bg-muted motion-safe:active:translate-y-0 [grid-area:more]"
        :aria-expanded="open"
        :aria-label="tr('Задачи: {v0}', { v0: row.person.name })"
        :data-test="`load-toggle-${row.person.userId}`"
        @click="emit('toggle')"
      ><ChevronDown class="size-4 transition-transform" :class="open && 'rotate-180'" /></Button>
    </div>

    <div v-if="open" class="border-t border-border/60 bg-muted/30 px-4 py-2 @3xl:pl-16" :data-test="`load-tasks-${row.person.userId}`">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 py-1 text-xs text-muted-foreground">
        <span class="font-medium text-foreground">{{ mark.title }}</span>
        <Button v-if="row.person.capacity && row.person.canEditCapacity" type="button" variant="link" size="sm" class="h-auto p-0" @click="emit('capacity')">{{ tr('Ёмкость и отпуск') }}</Button>
      </div>
      <ul v-if="openTasks.length" class="divide-y divide-border/60">
        <li v-for="t in openTasks" :key="t.id" class="flex items-center gap-3 py-1.5">
          <div class="min-w-0 flex-1">
            <Button
              type="button"
              variant="link"
              size="xs"
              class="h-auto max-w-full justify-start whitespace-normal rounded border-0 p-0 text-left text-sm font-normal text-foreground"
              @click="emit('open-record', t.id)"
            ><span class="line-clamp-2 break-words @3xl:line-clamp-1">{{ t.title }}</span></Button>
            <p class="truncate text-xs text-muted-foreground">
              {{ t.key }} · {{ sprints.get(t.sprintKey) }} · {{ t.columnName }}<template v-if="t.blockedBy.length"> {{ tr('· ждёт') }} {{ t.blockedBy.join(', ') }}</template>
            </p>
          </div>
          <span v-if="view.unit === 'points'" class="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">{{ t.estimate == null ? tr('без оценки') : tr('{v0} оч.', { v0: points(t.estimate) }) }}</span>
          <LoadAssignMenu :view="view" :task="t" :label="tr('Передать')" :busy="busyId === t.id" @pick="(to) => emit('move', t, to)" />
        </li>
      </ul>
      <p v-if="doneTasks.length" class="py-1.5 text-xs text-muted-foreground"> {{ tr('Уже сделано:') }} {{ doneTasks.length }}<template v-if="view.unit === 'points'"> {{ tr('на') }} {{ unitText(doneTasks.reduce((n, t) => n + valueOf(t, 'points'), 0), 'points') }}</template> {{ tr('— входит во взятое.') }} </p>
      <p v-if="!row.tasks.length" class="py-1.5 text-xs text-muted-foreground">{{ tr('В этих спринтах задач на человеке нет.') }}</p>
    </div>
  </li>
</template>

<style scoped>
/* Телефон — карточка: имя с итогом, под ними полоса во всю ширину (шкала у всех одна), занятие и счёт. */
.load-grid {
  display: grid; align-items: center; gap: 0.5rem 0.75rem;
  grid-template-columns: 2rem minmax(0, 1fr) auto 1.75rem;
  grid-template-areas: 'face who mark more' 'bar bar bar bar' 'now now sum sum';
}
@container (min-width: 48rem) {
  .load-grid {
    gap: 0 1rem;
    grid-template-columns: 2rem minmax(0, 1.2fr) minmax(0, 1.5fr) 5.5rem minmax(0, 2.4fr) 8.5rem 1.75rem;
    grid-template-areas: 'face who bar sum now mark more';
  }
}
</style>
