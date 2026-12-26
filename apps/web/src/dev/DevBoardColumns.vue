<script setup lang="ts">
// Колонки доски таблицей в «Настройках проекта» (GitLab #397): порядок, цвет,
// название, шаг пути и предел — всё, что раньше было только в меню колонки на
// самой доске. Меню осталось; запросы и правила те же (board-columns.ts).
//
// Каждая правка сохраняется сразу, как и на доске: отдельной кнопки
// «Сохранить» нет, и забыть о ней нельзя.
import { computed, ref, watch } from 'vue';
import { api, type Board } from '../api';
import type { BoardColumn } from '../api/boards';
import { confirmAction } from '@/lib/action-help';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { AlertTriangle, ArrowDown, ArrowUp, GripVertical, Plus, Trash2, X } from '@/components/icons';
import { toast } from '@/components/ui/sonner';
import { COLUMN_COLORS } from './board-colors';
import { taskScopeKey, taskViewScope } from '../tasks/task-view-scope';
import { COLUMN_STAGES, columnStageMismatch, parseWipLimit, shiftColumn, type ColumnStageMismatch } from './board-columns';
import { moveInOrder } from './board-prefs';
import DevSelect from './DevSelect.vue';
import { t } from '@/i18n';

const props = defineProps<{ board: Board; canManage: boolean }>();
/** changed — перечитать доску; moved — при этом переехали и карточки. */
const emit = defineEmits<{ (e: 'changed', moved: boolean): void }>();

const editable = computed(() => props.canManage && !props.board.closedAt);
const busy = ref(false);

function columnColorLabel(color: string | null | undefined): string {
  const preset = COLUMN_COLORS.find((c) => c.value === color);
  return preset ? t(preset.label) : t('свой');
}

/** Порядок на экране: свой, пока сервер не ответил, иначе колонка прыгала бы назад. */
const pendingOrder = ref<number[] | null>(null);
const columns = computed<BoardColumn[]>(() => {
  const list = [...props.board.columns];
  const order = pendingOrder.value;
  return order ? list.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)) : list;
});

/** Сколько карточек в колонке; null — не знаем, и это не ноль. */
const counts = ref<Map<number, number> | null>(null);
let request = 0;
async function loadCounts(): Promise<void> {
  const current = ++request;
  counts.value = null;
  // При просмотре «Мои» или чужих задач пришла бы часть карточек. Неполное число
  // хуже прочерка: колонка с задачами коллег выглядела бы пустой.
  if (taskViewScope.value.mode !== 'all') return;
  try {
    const cards = await api.boards.cards(props.board.id);
    if (current !== request) return;
    const map = new Map<number, number>();
    for (const card of cards) map.set(card.columnId, (map.get(card.columnId) ?? 0) + 1);
    counts.value = map;
  } catch {
    // Без числа карточек таблица работает: занятую колонку сервер удалить не даст.
  }
}
const countOf = (id: number): number | null => (counts.value ? counts.value.get(id) ?? 0 : null);
watch(() => props.board.id, () => {
  pendingOrder.value = null;
  removing.value = null;
  drafts.value = {};
  void loadCounts();
});

/*
 * Правки идут по очереди: человек успевает исправить предел, пока сохраняется
 * название, и вторая правка не должна потеряться.
 */
let tail: Promise<unknown> = Promise.resolve();
let waiting = 0;
/** Выполнить правку. Не вышло — перечитываем: на экране останется то, что на сервере. */
function run(action: () => Promise<unknown>, failure: string, moved = false): Promise<boolean> {
  waiting += 1;
  busy.value = true;
  const result = tail.then(() => perform(action, failure, moved));
  tail = result;
  return result;
}
async function perform(action: () => Promise<unknown>, failure: string, moved: boolean): Promise<boolean> {
  try {
    await action();
    emit('changed', moved);
    return true;
  } catch (e) {
    toast.error(e instanceof Error && e.message ? e.message : failure);
    emit('changed', false);
    return false;
  } finally {
    waiting -= 1;
    busy.value = waiting > 0;
  }
}

/*
 * Набираемый текст. Доска перечитывается после каждой правки, и без черновика
 * ответ на одну правку стирал бы то, что человек в этот миг печатает рядом.
 */
const drafts = ref<Record<string, string>>({});
const typed = (field: 'name' | 'limit', col: BoardColumn): string =>
  drafts.value[`${field}:${col.id}`] ?? (field === 'name' ? col.name : col.wipLimit == null ? '' : String(col.wipLimit));
function type(field: 'name' | 'limit', col: BoardColumn, event: Event): void {
  drafts.value[`${field}:${col.id}`] = (event.target as HTMLInputElement).value;
}
function forget(field: 'name' | 'limit', col: BoardColumn, saved: string | undefined): void {
  // Пока правка сохранялась, человек мог начать новую — её не трогаем.
  if (drafts.value[`${field}:${col.id}`] === saved) delete drafts.value[`${field}:${col.id}`];
}

async function rename(col: BoardColumn): Promise<void> {
  const raw = drafts.value[`name:${col.id}`];
  const name = (raw ?? col.name).trim().slice(0, 60);
  // Колонка без названия не читается — возвращаем прежнее.
  if (name && name !== col.name) await run(() => api.boards.patchColumn(col.id, { name }), t('Не удалось переименовать колонку'));
  forget('name', col, raw);
}
async function setStage(col: BoardColumn, stage: string): Promise<void> {
  if (stage === col.stage) return;
  await run(() => api.boards.patchColumn(col.id, { stage }), t('Не удалось изменить шаг пути'));
}
async function setLimit(col: BoardColumn): Promise<void> {
  const raw = drafts.value[`limit:${col.id}`];
  if (raw === undefined) return;
  const wipLimit = parseWipLimit(raw);
  if (wipLimit === undefined) toast.error(t('Предел — целое число задач'));
  else if (wipLimit !== col.wipLimit) await run(() => api.boards.patchColumn(col.id, { wipLimit }), t('Не удалось сохранить предел'));
  forget('limit', col, raw);
}
function setColor(col: BoardColumn, color: string | null): void {
  if (color !== col.color) void run(() => api.boards.patchColumn(col.id, { color }), t('Не удалось сменить цвет'));
}

async function saveOrder(order: number[] | null): Promise<void> {
  if (!order || busy.value) return;
  pendingOrder.value = order;
  const ok = await run(() => api.boards.reorderColumns(props.board.id, order), t('Не удалось переставить колонки'));
  if (!ok) pendingOrder.value = null;
}
const ids = computed(() => columns.value.map((c) => c.id));
// Сервер прислал доску с тем же порядком — свой больше не нужен.
watch(() => props.board.columns.map((c) => c.id).join(), () => { pendingOrder.value = null; });
const dragging = ref<number | null>(null);
const over = ref<number | null>(null);
function drop(target: number): void {
  const from = dragging.value;
  dragging.value = null;
  over.value = null;
  if (from == null || from === target) return;
  void saveOrder(moveInOrder(ids.value, from, target, ids.value));
}

const newName = ref('');
async function add(): Promise<void> {
  const name = newName.value.trim();
  if (!name) return;
  if (await run(() => api.boards.addColumn(props.board.id, name), t('Не удалось добавить колонку'))) newName.value = '';
}

/** Колонка с задачами, которую хотят убрать: сначала спрашиваем, куда перенести. */
const removing = ref<{ id: number; moveTo: number } | null>(null);
async function askRemove(col: BoardColumn): Promise<void> {
  const others = columns.value.filter((c) => c.id !== col.id);
  if (!others.length) { toast.error(t('Нельзя удалить единственную колонку')); return; }
  if (countOf(col.id) !== 0) {
    removing.value = { id: col.id, moveTo: others[0]!.id };
    return;
  }
  const ok = await confirmAction(t('Удалить пустую колонку «{v0}»?', { v0: col.name }), {
    effect: t('Колонка исчезнет с доски.'), scope: t('Только выбранная пустая колонка.'), undo: t('Создайте колонку заново и настройте её правила.'),
  });
  if (ok) await remove(col, null);
}
async function remove(col: BoardColumn, moveTo: number | null): Promise<void> {
  await run(async () => {
    const { moved } = await api.boards.deleteColumn(props.board.id, col.id, moveTo);
    toast.success(moved > 0 ? t('Колонка удалена, задач перенесено: {v0}', { v0: moved }) : t('Колонка удалена'));
  }, t('Не удалось удалить колонку'), true);
  removing.value = null;
  // Не вышло — возможно, в колонку успели положить задачу: числа устарели.
  void loadCounts();
}
void loadCounts();
watch(taskScopeKey, () => void loadCounts());

const cell = 'h-8 rounded-md border border-border bg-background px-2 text-xs outline-none transition-colors focus:border-primary disabled:opacity-70';
const mismatchOf = (col: BoardColumn): ColumnStageMismatch | null =>
  columnStageMismatch(typed('name', col), col.stage);
</script>

<template>
  <div data-test="board-columns">
    <div class="hidden grid-cols-[4.75rem_minmax(0,1.3fr)_minmax(0,1fr)_5rem_4.5rem_2rem] items-center gap-2 border-b border-border px-1 pb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground lg:grid">
      <span>{{ t('Порядок') }}</span><span>{{ t('Название') }}</span><span>{{ t('Значит шаг пути') }}</span><span>{{ t('Предел') }}</span><span>{{ t('Карточек') }}</span><span class="sr-only">{{ t('Удалить') }}</span>
    </div>
    <ol :aria-label="t('Колонки доски по порядку')">
      <li
        v-for="(col, i) in columns" :key="col.id" data-test="column-row"
        class="border-b border-border py-2 transition-colors"
        :class="over === col.id ? 'bg-primary/5' : ''"
        @dragover.prevent="dragging !== null && (over = col.id)"
        @dragleave="over === col.id && (over = null)"
        @drop.prevent="drop(col.id)"
      >
        <div class="grid grid-cols-[4.75rem_minmax(0,1fr)_2rem] items-center gap-2 px-1 lg:grid-cols-[4.75rem_minmax(0,1.3fr)_minmax(0,1fr)_5rem_4.5rem_2rem]">
          <div class="flex items-center gap-0.5">
            <span
              v-if="editable" class="hidden cursor-grab text-muted-foreground lg:block" :title="t('Перетащить колонку')" draggable="true"
              @dragstart="dragging = col.id" @dragend="dragging = null; over = null"
            ><GripVertical class="size-4" aria-hidden="true" /></span>
            <Button
              type="button" variant="ghost" size="icon-xs"
              class="size-6 rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30 [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :disabled="!editable || busy || i === 0" :aria-label="t('Поднять колонку «{v0}»', { v0: col.name })" data-test="column-up"
              @click="saveOrder(shiftColumn(ids, col.id, -1))"
            ><ArrowUp class="size-3.5" /></Button>
            <Button
              type="button" variant="ghost" size="icon-xs"
              class="size-6 rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30 [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :disabled="!editable || busy || i === columns.length - 1" :aria-label="t('Опустить колонку «{v0}»', { v0: col.name })" data-test="column-down"
              @click="saveOrder(shiftColumn(ids, col.id, 1))"
            ><ArrowDown class="size-3.5" /></Button>
          </div>

          <div class="flex min-w-0 items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button
                  type="button" variant="outline" size="icon-xs"
                  class="size-6 shrink-0 rounded-full border-border p-0 shadow-none disabled:pointer-events-auto motion-safe:active:translate-y-0"
                  :disabled="!editable" :aria-label="t('Цвет колонки «{v0}»: {v1}', { v0: col.name, v1: columnColorLabel(col.color) })"
                  :title="t('Цвет шапки')" data-test="column-color"
                ><span class="size-3 rounded-full" :class="col.color ? '' : 'border border-dashed border-muted-foreground'" :style="col.color ? { backgroundColor: col.color } : undefined"></span></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" class="w-56">
                <div class="grid grid-cols-7 gap-1 p-1">
                  <DropdownMenuItem
                    v-for="cc in COLUMN_COLORS" :key="cc.key" :aria-label="t(cc.label)" :title="t(cc.label)"
                    class="grid size-6 place-items-center rounded-full border p-0"
                    :class="col.color === cc.value ? 'border-foreground' : 'border-border'"
                    :style="cc.value ? { backgroundColor: cc.value } : undefined"
                    @select="setColor(col, cc.value)"
                  ><X v-if="!cc.value" class="size-3 text-muted-foreground" /></DropdownMenuItem>
                </div>
              </DropdownMenuContent>
            </DropdownMenu>
            <input
              :value="typed('name', col)" :class="cell" class="min-w-0 flex-1 font-medium" maxlength="60" :disabled="!editable"
              :aria-label="t('Название колонки {v0}', { v0: i + 1 })" data-test="column-name"
              @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
              @input="type('name', col, $event)"
              @blur="rename(col)"
            />
          </div>

          <div class="order-last col-span-3 flex flex-wrap items-center gap-2 lg:order-none lg:contents">
            <DevSelect
              :model-value="col.stage" :options="COLUMN_STAGES.map((s) => ({ ...s, label: t(s.label) }))" :disabled="!editable"
              :aria-label="t('Что значит колонка «{v0}»', { v0: col.name })" data-test="column-stage"
              class="h-8 min-w-0 flex-1 border-control bg-background px-2 text-xs shadow-none lg:w-full"
              @update:model-value="(stage) => setStage(col, stage)"
            />
            <span class="text-xs text-muted-foreground lg:hidden" aria-hidden="true">{{ t('предел') }}</span>
            <input
              type="number" min="1" :value="typed('limit', col)" :class="cell" class="w-14 lg:w-20" :placeholder="t('нет')" :disabled="!editable"
              :title="t('Предел задач в колонке (WIP); пусто — без предела')" :aria-label="t('Предел задач в колонке «{v0}»', { v0: col.name })" data-test="column-limit"
              @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
              @input="type('limit', col, $event)"
              @blur="setLimit(col)"
            />
            <span class="text-xs tabular-nums text-muted-foreground" data-test="column-count">
              {{ countOf(col.id) ?? '—' }}<span class="lg:hidden"> {{ t('карт.') }}</span>
            </span>
          </div>

          <Button
            v-if="editable" type="button" variant="ghost" size="icon-xs" :disabled="busy || columns.length === 1" data-test="column-remove"
            class="rounded text-muted-foreground hover:bg-muted hover:text-destructive disabled:pointer-events-auto disabled:opacity-30 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :aria-label="t('Удалить колонку «{v0}»', { v0: col.name })" :title="columns.length === 1 ? t('Единственную колонку удалить нельзя') : t('Удалить колонку')"
            @click="askRemove(col)"
          ><Trash2 class="size-3.5" /></Button>
          <span v-else></span>
        </div>

        <div
          v-if="mismatchOf(col)"
          role="status"
          data-test="column-stage-warning"
          class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-status-warning-border bg-status-warning-bg px-2.5 py-1.5 text-xs text-status-warning-fg"
        >
          <AlertTriangle class="size-3.5 shrink-0 text-status-warning-icon" aria-hidden="true" />
          <span class="min-w-0 flex-1">{{ mismatchOf(col)!.message }}{{ t('. От значения зависят завершение задачи, аналитика и отчёты.') }}</span>
          <Button
            v-if="editable"
            type="button"
            variant="outline"
            size="xs"
            data-test="column-stage-fix"
            class="h-auto shrink-0 rounded border-status-warning-border bg-background/80 px-2 py-0.5 text-xs font-medium text-status-warning-fg shadow-none hover:border-status-warning-border hover:bg-background"
            @click="setStage(col, mismatchOf(col)!.expected)"
          >{{ t('Поставить «') }}{{ mismatchOf(col)!.expectedLabel }}»</Button>
        </div>

        <div v-if="removing?.id === col.id" role="group" :aria-label="t('Куда перенести задачи')" class="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 p-2 text-xs" data-test="column-move">
          <span>{{ countOf(col.id) == null ? t('В колонке могут быть задачи.') : t('В колонке карточек: {v0}.', { v0: countOf(col.id) }) }} {{ t('Перенести их в') }}</span>
          <DevSelect
            v-model="removing.moveTo"
            :options="columns.filter((x) => x.id !== col.id).map((c) => ({ value: c.id, label: c.name }))"
            :aria-label="t('Колонка для переноса')" data-test="column-move-to"
            class="h-8 w-auto min-w-36 border-control bg-background px-2 text-xs shadow-none"
          />
          <Button type="button" size="sm" variant="destructive" :disabled="busy" data-test="column-move-run" @click="remove(col, removing.moveTo)">{{ t('Перенести и удалить') }}</Button>
          <Button type="button" size="sm" variant="ghost" @click="removing = null">{{ t('Отмена') }}</Button>
        </div>
      </li>
    </ol>
    <form v-if="editable" class="flex flex-wrap items-center gap-2 pt-3" @submit.prevent="add">
      <Input v-model="newName" class="h-8 w-48 text-xs" maxlength="60" :placeholder="t('Новая колонка')" :aria-label="t('Название новой колонки')" data-test="column-new" />
      <Button type="submit" size="sm" variant="outline" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" :disabled="!newName.trim() || busy" data-test="column-add"><Plus class="size-3.5" /> {{ t('Колонка') }}</Button>
      <p class="min-w-48 flex-1 text-xs text-muted-foreground"> {{ t('Две колонки могут значить один шаг. Колонку с задачами можно удалить, только перенеся их в другую.') }} </p>
    </form>
    <p v-else class="pt-3 text-xs text-muted-foreground" data-test="columns-readonly">
      {{ board.closedAt ? t('Доска закрыта: колонки доступны только для чтения.') : t('Менять колонки может администратор, создатель доски или создатель проекта.') }}
    </p>
  </div>
</template>
