<script setup lang="ts">
// Список задач со всех досок сразу — по отбору «Моей работы».
//
// Жучок №68: «Не хватает раздела „Мои задачи“, где будут отображаться
// исключительно те задачи по проектам, где я являюсь исполнителем. Ходить по
// проектам и искать в досках неудобно». Досок под сотню — своя работа была
// размазана по ним, и собирали её глазами.
//
// Группируем по проекту и доске: место работы здесь такая же часть ответа, как
// сама задача, — по нему понятно, с кем о ней говорить.
//
// Отбор выбирает DevMyWork.vue. Под его блоками список показывает остальное:
// задачи из exclude уже на экране (GitLab #388).
import { computed, onMounted, ref, watch } from 'vue';
import { api, type TaskListScope } from '../api';
import type { WorkTask } from '../api/dev-my-work';
import { Loader2, RefreshCw } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { avatarColor } from './board-avatars';
import { overdueDays } from './board-colors';
import DevBlockedMoveDialog from './DevBlockedMoveDialog.vue';
import MyWorkRow from './MyWorkRow.vue';
import { columnPlace, hasEstimates } from './my-work';
import { useCompleteTask } from './use-complete-task';
import { t, intlLocale } from '@/i18n';

const props = withDefaults(defineProps<{
  scope?: TaskListScope;
  /** Сотрудник отбора user. */
  userId?: number | null;
  exclude?: readonly number[];
  title: string;
  hint?: string;
  /** Под блоками пустой список не занимает места: остаётся только строка управления. */
  quietEmpty?: boolean;
}>(), { scope: 'mine', userId: null, exclude: () => [], hint: '', quietEmpty: false });
const emit = defineEmits<{ (e: 'open-record', id: number): void; (e: 'completed'): void; (e: 'loaded', total: number): void }>();

/** Завершать кружком — только свои: в чужих списках строка лишь открывает задачу. */
const mine = computed(() => props.scope === 'mine');
const cards = ref<WorkTask[]>([]);
const offset = ref(0);
const total = ref(0);
const limit = ref(0);
const loadError = ref('');
const loading = ref(true);
const includeDone = ref(false);
const blockerDialog = ref<InstanceType<typeof DevBlockedMoveDialog> | null>(null);

// Переход на другую страницу или смена отбора отменяет применение запоздалого ответа.
let generation = 0;
const fetchPage = (start: number) => api.boards.taskList(props.scope, includeDone.value, start, {
  ...(props.scope === 'user' && props.userId != null ? { userId: props.userId } : {}),
  ...(props.exclude.length ? { exclude: props.exclude } : {}),
});

async function load(start = 0): Promise<void> {
  const request = ++generation;
  loading.value = true;
  loadError.value = '';
  cards.value = [];
  total.value = 0;
  offset.value = start;
  try {
    let page = await fetchPage(start);
    if (request !== generation) return;
    const lastOffset = () => Math.floor((page.total - 1) / page.limit) * page.limit;
    // Последняя задача страницы могла закрыться. Один повтор без рекурсии:
    // при следующем изменении списка можно обновить его вручную.
    if (start > 0 && !page.items.length && page.total > 0) {
      offset.value = lastOffset();
      page = await fetchPage(offset.value);
      if (request !== generation) return;
      if (!page.items.length && page.total > 0) {
        offset.value = lastOffset();
        loadError.value = t('Список задач снова изменился. Нажмите «Обновить».');
        return;
      }
    }
    if (!page.total) offset.value = 0;
    cards.value = page.items;
    total.value = page.total;
    limit.value = page.limit;
    emit('loaded', page.total);
  } catch (e) {
    if (request === generation) loadError.value = e instanceof Error ? e.message : t('Не удалось загрузить задачи');
  } finally {
    if (request === generation) loading.value = false;
  }
}

// Список показанного выше пересобирается при каждом ответе — сравниваем содержимое, а не ссылку.
watch(() => `${props.scope}:${props.userId ?? ''}:${props.exclude.join()}`, () => void load());

async function toggleDone(): Promise<void> {
  includeDone.value = !includeDone.value;
  await load();
}

const { completing, complete } = useCompleteTask(blockerDialog, async () => {
  await load(offset.value);
  emit('completed');
});

/** Задачи по доскам, доски — по проектам; порядок внутри задаёт сервер. */
interface Group { key: string; project: string; board: string; items: WorkTask[] }

const groups = computed<Group[]>(() => {
  const byBoard = new Map<number, Group>();
  for (const c of cards.value) {
    const g = byBoard.get(c.boardId)
      ?? { key: `b${c.boardId}`, project: c.projectName ?? t('Без проекта'), board: c.boardName, items: [] };
    byBoard.set(c.boardId, { ...g, items: [...g.items, c] });
  }
  return [...byBoard.values()].sort((a, b) =>
    a.project.localeCompare(b.project, intlLocale()) || a.board.localeCompare(b.board, intlLocale()));
});

/** Просроченная — незакрытая, день срока прошёл: то же правило, что в «Задачах» и на «Обзоре». */
const overdueCount = computed(() => cards.value.filter((c) => c.statusActive !== false && overdueDays(c.dueAt) > 0).length);

/** В колонке стоит задача, а делает её не смотрящий — называем кто. */
function noteOf(c: WorkTask): string {
  const people = mine.value ? [] : c.assignees.map((a) => a.name);
  return [columnPlace(c).column, ...(mine.value ? [] : [people.join(', ') || t('без исполнителя')])].filter(Boolean).join(' · ');
}

onMounted(load);
defineExpose({ reload: () => load(offset.value) });
</script>

<template>
  <section class="flex flex-col gap-2" data-test="my-tasks">
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <template v-if="!quietEmpty || total > 0 || loadError">
        <h2 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {{ title }}<span v-if="!loading && !loadError"> · {{ total }}</span>
        </h2>
        <span v-if="hint" class="text-muted-foreground">{{ hint }}</span>
        <span v-if="overdueCount > 0" class="font-semibold text-destructive"> {{ t('просрочено') }}{{ total > cards.length ? t(' на странице') : '' }}: {{ overdueCount }}
        </span>
      </template>
      <span class="flex-1"></span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        :selected="includeDone"
        :aria-pressed="includeDone"
        class="h-auto px-2 py-1 text-xs"
        :class="includeDone ? '' : 'text-muted-foreground hover:text-foreground'"
        :title="t('Показывать ли выполненные задачи')"
        @click="toggleDone"
      >{{ includeDone ? t('С выполненными') : t('Только незакрытые') }}</Button>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="h-auto gap-1 px-2 py-1 text-xs font-normal text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :disabled="loading"
        @click="load(offset)"
      >
        <RefreshCw class="size-3.5" :class="loading ? 'animate-spin' : ''" /> {{ t('Обновить') }} </Button>
    </div>

    <div v-if="loading" class="flex items-center gap-2 p-6 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" /> {{ t('Загрузка…') }} </div>

    <p v-else-if="loadError" role="alert" class="p-4 text-sm text-destructive">{{ loadError }}</p>

    <template v-else-if="cards.length === 0">
      <p
        v-if="!quietEmpty || includeDone"
        class="rounded-card border border-dashed border-border p-8 text-center text-sm text-muted-foreground"
      >
        <template v-if="mine">{{ t('На вас ничего не назначено') }}{{ includeDone ? '' : t(' из незакрытого') }}.</template>
        <template v-else>{{ t('На доступных досках нет') }} {{ includeDone ? '' : t('незакрытых ') }}{{ t('задач с этим отбором.') }}</template>
      </p>
    </template>

    <template v-else>
      <DevBlockedMoveDialog v-if="mine" ref="blockerDialog" />
      <Card v-for="g in groups" :key="g.key" class="@container overflow-hidden">
        <h3 class="flex items-center gap-2 border-b border-border/60 bg-muted/50 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <span
            class="grid size-5 shrink-0 place-items-center rounded text-xs font-bold leading-none text-white"
            :style="{ backgroundColor: avatarColor(g.project) }"
          >{{ g.project.slice(0, 1).toUpperCase() }}</span>
          <span class="min-w-0 truncate">{{ g.project }} · {{ g.board }}</span>
          <span class="font-normal normal-case">{{ g.items.length }}</span>
        </h3>
        <MyWorkRow
          v-for="c in g.items" :key="c.id" :task="c" :completable="mine" :completing="completing" :note="noteOf(c)" :step-hint="columnPlace(c).hint" :estimates="hasEstimates(g.items)"
          @open="emit('open-record', c.id)" @complete="(event) => complete(c, event)"
        />
      </Card>
    </template>

    <nav v-if="total > limit" class="flex items-center justify-center gap-3 pt-1 text-xs" :aria-label="t('Страницы задач')">
      <Button type="button" variant="outline" size="xs" :disabled="offset === 0"
        @click="load(Math.max(0, offset - limit))">{{ t('Назад') }}</Button>
      <span aria-live="polite" class="tabular-nums">{{ offset + 1 }}–{{ offset + cards.length }} {{ t('из') }} {{ total }}</span>
      <Button type="button" variant="outline" size="xs" :disabled="offset + limit >= total"
        @click="load(offset + limit)">{{ t('Далее') }}</Button>
    </nav>
  </section>
</template>
