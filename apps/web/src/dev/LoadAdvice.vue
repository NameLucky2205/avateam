<script setup lang="ts">
// «Что можно сделать»: кому из свободных в той же команде отдать лишнее. Экран
// только предлагает — передаёт человек, увидев список задач (GitLab #395).
import { computed, ref } from 'vue';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import type { LoadSprint, LoadTask } from '../api';
import { adviceOf, points, sprintTitle, stateMark, unitText, valueOf, type Advice, type LoadView } from './people-load';
import { plural } from './intake-rows';

const props = defineProps<{ view: LoadView; sprints: readonly LoadSprint[]; busy: boolean }>();
const emit = defineEmits<{
  (e: 'move', list: Array<{ task: LoadTask; to: number }>): void;
  (e: 'open-record', id: number): void;
  (e: 'open-board', boardId: number): void;
}>();

const opened = ref<string | null>(null);
const list = computed(() => adviceOf(props.view, props.sprints));

function title(a: Advice): string {
  if (a.kind === 'assign') return `Отдать ${a.task.key} · ${a.to.person.name}`;
  if (a.kind === 'stuck') return `${a.from.person.name}: передать некому`;
  const more = a.tasks.length - 1;
  return `Передать ${a.tasks[0]!.key}${more ? ` и ещё ${more} ${plural(more, 'задачу', 'задачи', 'задач')}` : ''} · ${a.from.person.name} → ${a.to.person.name}`;
}
function note(a: Advice): string {
  const unit = props.view.unit;
  if (a.kind === 'assign') return `${a.task.title} · может взять ещё ${unitText(a.to.free, unit)}`;
  if (a.kind === 'stuck') return `${stateMark(a.from, unit).title} · ${sprintTitle(a.sprint)}: свободных в команде нет. Уберите часть задач из спринта или добавьте человека.`;
  return `${a.to.person.name} может взять ещё ${unitText(a.to.free, unit)} · ${a.left ? `перегруз снизится до ${points(a.left)}` : 'перегруз уйдёт'}`;
}
</script>

<template>
  <Card class="min-w-0 self-start overflow-hidden" data-test="load-advice">
    <div class="flex min-h-11 items-center border-b border-border/60 bg-muted/50 px-4">
      <h2 class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Что можно сделать</h2>
    </div>
    <ul v-if="list.length" class="divide-y divide-border/60">
      <li v-for="a in list" :key="a.key" class="px-4 py-3" :data-test="`advice-${a.key}`">
        <div class="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div class="min-w-48 flex-1">
            <p class="break-words text-sm">{{ title(a) }}</p>
            <p class="mt-0.5 break-words text-xs leading-relaxed text-muted-foreground">{{ note(a) }}</p>
          </div>
          <Button v-if="a.kind === 'transfer'" type="button" class="shrink-0" size="sm" variant="outline" :aria-expanded="opened === a.key" @click="opened = opened === a.key ? null : a.key">{{ opened === a.key ? 'Свернуть' : 'Показать' }}</Button>
          <Button v-else-if="a.kind === 'assign'" type="button" class="shrink-0" size="sm" variant="outline" :disabled="busy" @click="emit('move', [{ task: a.task, to: a.to.person.userId }])">Назначить</Button>
          <Button v-else type="button" class="shrink-0" size="sm" variant="outline" @click="emit('open-board', a.sprint.boardId)">Открыть спринт</Button>
        </div>
        <div v-if="a.kind === 'transfer' && opened === a.key" class="mt-2 rounded-lg bg-muted/50 px-3 py-2">
          <div v-for="t in a.tasks" :key="t.id" class="flex items-baseline gap-2 py-1 text-sm">
            <Button
              type="button"
              variant="link"
              size="xs"
              class="block h-auto min-w-0 flex-1 whitespace-normal break-words rounded border-0 p-0 text-left text-sm font-normal text-foreground"
              @click="emit('open-record', t.id)"
            >{{ t.key }} · {{ t.title }}</Button>
            <span class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ view.unit === 'points' ? `${points(valueOf(t, 'points'))} оч.` : t.columnName }}</span>
          </div>
          <Button type="button" variant="default" size="sm" class="mt-1.5" data-test="advice-apply" :disabled="busy" @click="emit('move', a.tasks.map((task) => ({ task, to: a.to.person.userId })))">
            {{ busy ? 'Передаём…' : `Передать · ${a.to.person.name}` }}
          </Button>
        </div>
      </li>
    </ul>
    <p v-else class="px-4 py-6 text-sm text-muted-foreground">Менять ничего не нужно: перегруза нет, свободных задач, которые можно отдать, тоже.</p>
  </Card>
</template>
