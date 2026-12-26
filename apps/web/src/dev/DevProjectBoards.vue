<script setup lang="ts">
import { computed, ref } from 'vue';
import { Button } from '@/components/ui/button';
import { api, type Board, type BoardSprint } from '../api';
import { dayWithYear } from './dev-dates';
import { t } from '@/i18n';

const props = defineProps<{ boards: readonly Board[]; projectId: number }>();
const emit = defineEmits<{ (e: 'open-board', boardId: number, projectId: number): void }>();

const groups = computed(() => {
  const boards = props.boards.filter(b => b.projectId === props.projectId);
  return [
    { title: t('Доски'), items: boards.filter(b => !b.closedAt && b.kind !== 'sprint') },
    { title: t('Спринты'), items: boards.filter(b => !b.closedAt && b.kind === 'sprint') },
    { title: t('Архив'), items: boards.filter(b => b.closedAt) },
  ].filter(g => g.items.length);
});

const sprintStates = { active: t('Идёт'), planned: t('Запланирован'), closed: t('Завершён') };
const expanded = ref<number | null>(null);
const loading = ref(false);
const error = ref('');
const sprints = ref<BoardSprint[]>([]);

// Не обходим все доски проекта при входе на вкладку. У каждой постоянной
// доски свой список спринтов, для новой карточки проекта компонент перемонтируется.
let generation = 0;
async function toggleSprints(boardId: number): Promise<void> {
  const request = ++generation;
  expanded.value = expanded.value === boardId ? null : boardId;
  sprints.value = [];
  error.value = '';
  if (expanded.value === null) return;
  loading.value = true;
  try {
    const list = await api.devSprints.list(boardId);
    if (request === generation) sprints.value = list.filter(sprint => sprint.boardId === boardId);
  } catch {
    if (request === generation) error.value = t('Не удалось загрузить спринты. Откройте список ещё раз.');
  } finally {
    if (request === generation) loading.value = false;
  }
}
</script>

<template>
  <div class="space-y-4 p-3 text-xs">
    <p v-if="!groups.length" class="text-muted-foreground">{{ t('В проекте нет доступных досок.') }}</p>
    <section v-for="group in groups" :key="group.title">
      <h3 class="mb-1 font-medium">{{ group.title }} · {{ group.items.length }}</h3>
      <ul class="divide-y divide-border">
        <li v-for="board in group.items" :key="board.id" class="py-2">
          <div class="flex items-start gap-2">
            <Button
              type="button"
              variant="link"
              size="xs"
              class="block h-auto min-w-0 flex-1 whitespace-normal break-words p-0 text-left text-xs font-medium [overflow-wrap:anywhere]"
              @click="emit('open-board', board.id, projectId)"
            >{{ board.name }}</Button>
            <Button
              v-if="board.kind === 'standard' || board.kind === 'backlog'"
              type="button"
              variant="ghost"
              size="xs"
              class="h-auto shrink-0 rounded px-2 py-1 text-xs font-normal hover:bg-muted"
              :aria-expanded="expanded === board.id"
              :aria-label="t('Спринты доски «') + board.name + '»'"
              @click="toggleSprints(board.id)"
            > {{ t('Спринты') }} {{ expanded === board.id ? '▴' : '▾' }}
            </Button>
          </div>
          <div class="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
            <span v-if="board.kind === 'milestones'">{{ t('Вехи') }}</span>
            <span>{{ t('Открыто задач') }} {{ board.cardCount }}</span>
            <span v-if="board.startsOn">{{ t('с') }} {{ dayWithYear(board.startsOn) }}</span>
            <span v-if="board.endsOn">{{ t('по') }} {{ dayWithYear(board.endsOn) }}</span>
          </div>
          <div v-if="expanded === board.id" class="mt-2 rounded-md bg-muted/50 px-3 py-2">
            <p v-if="loading" role="status">{{ t('Загрузка спринтов…') }}</p>
            <p v-else-if="error" role="alert" class="text-destructive">{{ error }}</p>
            <p v-else-if="!sprints.length" class="text-muted-foreground">{{ t('У доски пока нет спринтов.') }}</p>
            <ul v-else class="space-y-2">
              <li v-for="sprint in sprints" :key="sprint.id">
                <div class="break-words font-medium">{{ sprint.name }}</div>
                <span class="text-muted-foreground">{{ sprintStates[sprint.state] }} {{ t('· выполнено') }} {{ sprint.doneTasks }} {{ t('из') }} {{ sprint.totalTasks }}<template v-if="sprint.endsOn"> {{ t('· до') }} {{ dayWithYear(sprint.endsOn) }}</template>
                </span>
              </li>
            </ul>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>
