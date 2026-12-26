<script setup lang="ts">
// «Раздать»: все задачи без исполнителя сразу. Предложение уже стоит, решает
// человек; назначаются только те, у кого выбран исполнитель (GitLab #395).
import { computed, ref, watch } from 'vue';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { LoadTask } from '../api';
import { assignChoices, points, shareOut, sprintTitle, unitText, valueOf, type LoadView } from './people-load';
import { tasksText } from './backlog-rows';
import DevSelect from './DevSelect.vue';
import { t as tr } from '@/i18n';

const props = defineProps<{ view: LoadView; busy: boolean }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{
  (e: 'assign', list: Array<{ task: LoadTask; to: number }>): void;
  (e: 'open-record', id: number): void;
}>();

const picked = ref<Record<number, number | null>>({});
watch(open, (now) => {
  if (!now) return;
  const offer = shareOut(props.view);
  picked.value = Object.fromEntries(props.view.unassigned.map((t) => [t.id, offer.get(t.id)?.person.userId ?? null]));
}, { immediate: true });

const sprints = computed(() => new Map(props.view.sums.map((s) => [s.sprint.key, sprintTitle(s.sprint)])));
const list = computed(() => props.view.unassigned.flatMap((task) => {
  const to = picked.value[task.id];
  return to == null || !task.canChange ? [] : [{ task, to }];
}));
/** Кого перегрузит весь выбор разом: в списках видна только одна задача. */
const crowded = computed(() => props.view.rows.flatMap((r) => {
  const extra = list.value.filter((x) => x.to === r.person.userId).reduce((n, x) => n + valueOf(x.task, props.view.unit), 0);
  return extra && extra > r.free ? [tr('{v0} — на {v1}', { v0: r.person.name, v1: unitText(Math.round((extra - r.free) * 10) / 10, props.view.unit) })] : [];
}));
const optionsOf = (task: LoadTask): Array<{ value: number | null; label: string }> => [
  { value: null, label: tr('Не назначать') },
  ...assignChoices(props.view, task).map((c) => ({ value: c.person.userId, label: `${c.person.name} · ${c.note}` })),
];
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="sm:max-w-2xl" :description="tr('Назначить исполнителей задачам спринтов')">
      <DialogHeader>
        <DialogTitle>{{ tr('Раздать задачи без исполнителя') }}</DialogTitle>
        <p class="text-sm text-muted-foreground">{{ tr('Предложены свободные люди из команды спринта. Где места ни у кого нет, исполнитель не выбран.') }}</p>
      </DialogHeader>
      <ul class="divide-y divide-border/60">
        <li v-for="t in view.unassigned" :key="t.id" class="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center" :data-test="`share-${t.id}`">
          <div class="min-w-0 flex-1">
            <Button
              type="button"
              variant="link"
              size="xs"
              class="h-auto max-w-full justify-start whitespace-normal rounded border-0 p-0 text-left text-sm font-normal text-foreground"
              @click="emit('open-record', t.id)"
            ><span class="line-clamp-2 break-words">{{ t.title }}</span></Button>
            <p class="truncate text-xs text-muted-foreground">{{ t.key }} · {{ sprints.get(t.sprintKey) }}<template v-if="view.unit === 'points'"> · {{ t.estimate == null ? tr('без оценки') : tr('{v0} оч.', { v0: points(t.estimate) }) }}</template></p>
          </div>
          <DevSelect v-if="t.canChange" v-model="picked[t.id]!" class="w-full sm:w-64" :aria-label="tr('Исполнитель: {v0}', { v0: t.title })" :options="optionsOf(t)" />
          <span v-else class="text-xs text-muted-foreground">{{ tr('Нет права менять') }}</span>
        </li>
      </ul>
      <p v-if="crowded.length" role="status" class="text-sm text-status-danger-fg" data-test="share-crowded">{{ tr('Будет перегруз:') }} {{ crowded.join(', ') }}.</p>
      <div class="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" :disabled="busy" @click="open = false">{{ tr('Отмена') }}</Button>
        <Button type="button" variant="default" size="sm" data-test="share-apply" :disabled="busy || !list.length" @click="emit('assign', list)">
          {{ busy ? tr('Назначаем…') : list.length ? tr('Назначить {v0}', { v0: tasksText(list.length) }) : tr('Никто не выбран') }}
        </Button>
      </div>
    </DialogContent>
  </Dialog>
</template>
