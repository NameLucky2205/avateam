<script setup lang="ts">
// Состав релиза (GitLab #392): отбор, изменения после старта и задачи по группам —
// по плану, перенесено, вне плана, найдено в релизе.
import { computed, ref } from 'vue';
import type { DevEpicItem } from '../api/dev-epics';
import type { ReleaseCard, ReleaseFoundBug, ReleaseTasks, ReleaseTask } from '../api/dev-product-releases';
import { Button } from '@/components/ui/button';
import { ddmm } from './backlog-rows';
import DevReleaseTaskRow from './DevReleaseTaskRow.vue';
import DevTag from './DevTag.vue';
import { severityTone } from './dev-tones';
import { severityLabel } from './intake-rows';
import { PHONE_ROW } from './phone-row';
import { changeItems, changeLines, filterChips, groupReleaseTasks, sizeText, type ReleaseFilter } from './release-tasks';
import { t as tr } from '@/i18n';

const props = defineProps<{ release: ReleaseCard; data: ReleaseTasks; epics?: readonly DevEpicItem[] }>();
const emit = defineEmits<{ (e: 'open-record', id: number): void }>();

/** Столько строк группы видно сразу: открытые и возвращённые стоят первыми. */
const PREVIEW = 4;

const started = computed(() => props.release.startedAt !== null);
const chips = computed(() => filterChips(props.data.tasks, started.value));
const picked = ref<ReleaseFilter>('all');
/** Отбор мог исчезнуть вместе с последней своей задачей. */
const filter = computed<ReleaseFilter>(() => (chips.value.some((c) => c.key === picked.value) ? picked.value : 'all'));
const groups = computed(() => {
  const tasks = filter.value === 'returns' ? props.data.tasks.filter((t) => t.returns > 0) : props.data.tasks;
  return groupReleaseTasks(tasks, started.value).filter((g) => filter.value === 'all' || filter.value === 'returns' || g.key === filter.value);
});
const opened = ref<ReadonlySet<string>>(new Set());
function toggle(key: string): void {
  const next = new Set(opened.value);
  if (!next.delete(key)) next.add(key);
  opened.value = next;
}

const lines = computed(() => changeLines(props.data));
const items = computed(() => changeItems(props.data));
const history = ref(false);
const heading = 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';

const foundInReleaseBugs = computed<ReleaseFoundBug[]>(() =>
  props.data.foundInRelease ?? props.release.foundInRelease ?? [],
);

const hasEpics = computed(() => (props.epics?.length ?? 0) > 0);
const groupModeChoice = ref<'epics' | 'groups' | null>(null);
const groupMode = computed<'epics' | 'groups'>(() => {
  if (!hasEpics.value) return 'groups';
  return groupModeChoice.value ?? 'epics';
});

const epicGroups = computed<Array<{
  key: string;
  title: string;
  note: string;
  tasks: ReleaseTask[];
}>>(() => {
  if (!hasEpics.value) return [];
  const filteredTasks = filter.value === 'returns'
    ? props.data.tasks.filter((t) => t.returns > 0)
    : props.data.tasks;
  const byId = new Map(filteredTasks.map((t) => [t.id, t]));
  const assigned = new Set<number>();
  const out: Array<{ key: string; title: string; note: string; tasks: ReleaseTask[] }> = [];

  for (const epic of props.epics ?? []) {
    const epicTasks: ReleaseTask[] = [];
    for (const et of epic.tasks) {
      const found = byId.get(et.id);
      if (found) {
        epicTasks.push(found);
        assigned.add(found.id);
      }
    }
    if (!epicTasks.length && filter.value !== 'all') continue;
    const closedCount = epicTasks.filter((t) => t.closed).length;
    out.push({
      key: `epic-${epic.id}`,
      title: tr('Эпик · {v0}', { v0: epic.title }),
      note: epicTasks.length ? tr('{v0}/{v1} закрыто', { v0: closedCount, v1: epicTasks.length }) : tr('нет задач в этом отборе'),
      tasks: epicTasks,
    });
  }

  const ungrouped = filteredTasks.filter((t) => !assigned.has(t.id));
  if (ungrouped.length) {
    const closedCount = ungrouped.filter((t) => t.closed).length;
    out.push({
      key: 'epic-ungrouped',
      title: tr('Без эпика'),
      note: tr('{v0}/{v1} закрыто', { v0: closedCount, v1: ungrouped.length }),
      tasks: ungrouped,
    });
  }
  return out;
});
</script>

<template>
  <div v-if="chips.length > 1 || hasEpics" class="flex flex-wrap items-center gap-2" :class="PHONE_ROW" role="group" :aria-label="tr('Отбор задач релиза')">
    <template v-if="chips.length > 1">
      <Button
        v-for="chip in chips" :key="chip.key" type="button" variant="outline" size="xs"
        :selected="filter === chip.key" :data-test="`release-filter-${chip.key}`" :aria-pressed="filter === chip.key"
        class="h-auto min-h-7 rounded-full px-2.5 py-0.5 text-sm font-normal shadow-none motion-safe:active:translate-y-0"
        @click="picked = chip.key"
      >{{ chip.label }} · {{ chip.count }}</Button>
    </template>
    <div v-if="hasEpics" class="ml-auto flex items-center gap-1" role="group" :aria-label="tr('Группировка задач релиза')">
      <Button
        type="button"
        variant="outline"
        size="xs"
        data-test="release-view-epics"
        :selected="groupMode === 'epics'"
        :aria-pressed="groupMode === 'epics'"
        class="h-auto min-h-7 rounded-full px-2.5 py-0.5 text-xs shadow-none motion-safe:active:translate-y-0"
        :class="groupMode === 'epics' ? '' : 'text-muted-foreground hover:text-foreground'"
        @click="groupModeChoice = 'epics'"
      >{{ tr('По эпикам') }}</Button>
      <Button
        type="button"
        variant="outline"
        size="xs"
        data-test="release-view-groups"
        :selected="groupMode === 'groups'"
        :aria-pressed="groupMode === 'groups'"
        class="h-auto min-h-7 rounded-full px-2.5 py-0.5 text-xs shadow-none motion-safe:active:translate-y-0"
        :class="groupMode === 'groups' ? '' : 'text-muted-foreground hover:text-foreground'"
        @click="groupModeChoice = 'groups'"
      >{{ tr('По группам') }}</Button>
    </div>
  </div>

  <section v-if="started && filter === 'all'" class="overflow-hidden rounded-lg border border-border bg-card" :aria-label="tr('Изменения после старта')" data-test="release-changes">
    <header class="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 sm:px-4" :class="lines.length > 0 && 'border-b border-border bg-muted/40'">
      <h4 class="min-w-0 flex-1 basis-52" :class="heading">{{ tr('Изменения после старта') }}</h4>
      <span class="text-xs text-muted-foreground">{{ lines.length ? sizeText(data) : tr('состав не менялся') }}</span>
      <Button v-if="items.length" type="button" size="sm" variant="ghost" class="ml-auto" :aria-expanded="history" data-test="release-history" @click="history = !history">{{ history ? tr('Свернуть') : tr('Вся история') }}</Button>
    </header>
    <ul v-if="lines.length && !history" class="grid gap-3 px-3 py-3 sm:px-4">
      <li v-for="line in lines" :key="line.key" class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5" :data-test="`release-change-${line.key}`">
        <span>{{ line.sign }} {{ line.text }}</span>
        <span class="min-w-0 break-words text-xs text-muted-foreground sm:max-w-[60%] sm:text-right">{{ line.detail }}</span>
      </li>
    </ul>
    <ul v-else-if="history" class="max-h-96 divide-y divide-border overflow-y-auto" data-test="release-history-list">
      <li v-for="item in items" :key="`${item.sign}${item.id}`" class="flex items-start gap-3 px-3 py-2 sm:px-4">
        <span class="w-3 shrink-0 font-semibold" :class="item.sign === '+' ? 'text-status-success-fg' : 'text-muted-foreground'">{{ item.sign }}</span>
        <div class="min-w-0 flex-1">
          <Button
            type="button"
            variant="link"
            size="xs"
            class="h-auto max-w-full justify-start border-0 rounded p-0 text-left text-sm font-normal text-foreground"
            :title="item.title"
            @click="emit('open-record', item.id)"
          ><span class="truncate">{{ item.title }}</span></Button>
          <p class="break-words text-xs text-muted-foreground">{{ item.key }} · {{ item.detail }}</p>
        </div>
        <time v-if="item.at" :datetime="item.at" class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ ddmm(item.at) }}</time>
      </li>
    </ul>
  </section>

  <div v-if="groupMode === 'epics' && epicGroups.length" class="overflow-hidden rounded-lg border border-border bg-card" data-test="release-epic-groups">
    <section v-for="group in epicGroups" :key="group.key" :aria-label="group.title" class="border-b border-border last:border-b-0" :data-test="`release-group-${group.key}`">
      <header class="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-border bg-muted/40 px-3 py-1.5 sm:px-4">
        <h4 class="min-w-0 flex-1 basis-52" :class="heading">{{ group.title }}</h4>
        <DevTag small>{{ group.note }}</DevTag>
        <Button
          v-if="group.tasks.length > PREVIEW" type="button" size="sm" variant="ghost" class="ml-auto" :aria-expanded="opened.has(group.key)"
          :data-test="`release-more-${group.key}`" @click="toggle(group.key)"
        >{{ opened.has(group.key) ? tr('Свернуть') : tr('Показать все') }}</Button>
      </header>
      <p v-if="!group.tasks.length" class="px-4 py-3 text-xs text-muted-foreground">{{ tr('В этом эпике пока нет задач из состава релиза.') }}</p>
      <DevReleaseTaskRow
        v-for="task in opened.has(group.key) ? group.tasks : group.tasks.slice(0, PREVIEW)" :key="task.id"
        :task="task" :product-name="release.productName" :show-reason="started && !task.planned" @open="emit('open-record', task.id)"
      />
    </section>
  </div>
  <div v-else-if="groups.length" class="overflow-hidden rounded-lg border border-border bg-card" data-test="release-groups">
    <section v-for="group in groups" :key="group.key" :aria-label="group.title" class="border-b border-border last:border-b-0" :data-test="`release-group-${group.key}`">
      <header class="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-border bg-muted/40 px-3 py-1.5 sm:px-4">
        <h4 class="min-w-0 flex-1 basis-52" :class="heading">{{ group.title }} · {{ group.summary }}</h4>
        <span class="text-xs text-muted-foreground">{{ group.note }}</span>
        <Button
          v-if="group.tasks.length > PREVIEW" type="button" size="sm" variant="ghost" class="ml-auto" :aria-expanded="opened.has(group.key)"
          :data-test="`release-more-${group.key}`" @click="toggle(group.key)"
        >{{ opened.has(group.key) ? tr('Свернуть') : tr('Показать все') }}</Button>
      </header>
      <DevReleaseTaskRow
        v-for="task in opened.has(group.key) ? group.tasks : group.tasks.slice(0, PREVIEW)" :key="task.id"
        :task="task" :product-name="release.productName" :show-reason="started && !task.planned" @open="emit('open-record', task.id)"
      />
    </section>
  </div>
  <p v-else-if="!foundInReleaseBugs.length" class="rounded-lg border border-dashed border-border px-4 py-6 text-center text-muted-foreground" data-test="release-empty"> {{ tr('В релизе пока нет задач. Нажмите «Добавить задачу» или поставьте веху на эту доску — её подзадачи войдут в релиз сами.') }} </p>

  <!-- Группа «Найдено в релизе»: баги и регрессии, сломанные этим релизом (#416). -->
  <section
    v-if="foundInReleaseBugs.length"
    class="overflow-hidden rounded-lg border border-status-danger-border/60 bg-card"
    :aria-label="tr('Найдено в релизе')"
    data-test="release-found-in-release"
  >
    <header class="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-border bg-status-danger-bg/50 px-3 py-1.5 sm:px-4">
      <h4 class="min-w-0 flex-1 basis-52" :class="heading"> {{ tr('Найдено в релизе ·') }} {{ foundInReleaseBugs.length }}
      </h4>
      <span class="text-xs text-muted-foreground">{{ tr('баги и регрессии, связанные с этим релизом') }}</span>
    </header>
    <ul class="divide-y divide-border">
      <li
        v-for="bug in foundInReleaseBugs"
        :key="bug.id"
        class="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm sm:px-4"
        :data-test="`release-found-bug-${bug.id}`"
      >
        <div class="min-w-0 flex-1 basis-56">
          <Button
            type="button"
            variant="link"
            size="xs"
            class="h-auto min-h-6 max-w-full justify-start gap-1.5 border-0 rounded p-0 text-left text-sm font-medium text-foreground hover:text-primary"
            @click="emit('open-record', bug.id)"
          >
            <span class="shrink-0 font-mono text-xs text-muted-foreground">{{ bug.key }}</span>
            <span class="truncate">{{ bug.title }}</span>
          </Button>
          <p v-if="bug.projectName || bug.assignee" class="text-xs text-muted-foreground">
            {{ [bug.projectName, bug.assignee?.name ?? tr('без исполнителя')].filter(Boolean).join(' · ') }}
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          <DevTag v-if="bug.severity" v-bind="severityTone(bug.severity)">{{ severityLabel(bug.severity) }}</DevTag>
          <DevTag v-if="bug.component">{{ bug.component }}</DevTag>
          <DevTag :tone="bug.closed ? 'success' : 'danger'">{{ bug.statusName ?? (bug.closed ? tr('Закрыт') : tr('Открыт')) }}</DevTag>
        </div>
      </li>
    </ul>
  </section>
</template>
