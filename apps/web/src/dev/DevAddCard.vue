<script setup lang="ts">
// Добавление задачи в колонку доски: поиск по номеру или заголовку.
//
// Списком выбирать нельзя — задач десятки тысяч, и «первые 500» никогда не
// покажут нужную. Ищем на сервере, показываем короткий список, добавляем
// щелчком. Задачи, уже стоящие на этой доске, сервер из выдачи убирает.
import { nextTick, ref, watch } from 'vue';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Loader2, Search } from '@/components/icons';
import { api, type BoardCandidate, type BoardColumn } from '../api';
import { toast } from '@/components/ui/sonner';
import { createLatestGuard } from '../lib/latest';
import {
  choiceLabel, closedPlacementChoices, closedPlacementNotice, consentHelp, moveWithReopenConsent, type PlacementChoice,
} from './closed-placement';
import { confirmAction } from '@/lib/action-help';
import { CLOSE_WITH_CHILDREN_HELP, withOpenChildrenConsent } from '../records/open-children-consent';
import { withReturnReasonPrompt } from '../records/return-reason-prompt';
import { boardCardKey, boardNumberTitle, isDoneTarget } from './board-cards';
import DevBlockedMoveDialog from './DevBlockedMoveDialog.vue';
import DevReturnReasonDialog from './DevReturnReasonDialog.vue';
import { t } from '@/i18n';

const props = defineProps<{
  boardId: number;
  columnId: number;
  /** Колонки доски: закрытой задаче предлагаем колонку её статуса (жучки №148, №158). */
  columns: readonly BoardColumn[];
}>();
const emit = defineEmits<{ (e: 'added', recordId: number): void }>();

const open = ref(false);
const q = ref('');
const items = ref<BoardCandidate[]>([]);
const loading = ref(false);
/** Поиск упал: «Ничего не нашлось» здесь было бы неправдой. */
const searchError = ref('');
const adding = ref<number | null>(null);
const blockerDialog = ref<InstanceType<typeof DevBlockedMoveDialog> | null>(null);
const returnReasonDialog = ref<InstanceType<typeof DevReturnReasonDialog> | null>(null);
/** Ответы поиска приходят не по порядку: применяем только последний. */
const searchGuard = createLatestGuard();

/*
 * Выбрана закрытая задача, и выбранная колонка сменила бы её статус.
 *
 * Было (жучки №148, №158): выполненная #60732, добавленная в Backlog, молча
 * становилась «Новой» — в списке выбора было написано «Выполнена», а после
 * щелчка задачу переоткрывали без вопроса. Стало: спрашиваем — положить в
 * колонку её статуса или осознанно вернуть в работу.
 */
const pending = ref<{ candidate: BoardCandidate; choices: PlacementChoice[]; notice: string } | null>(null);

const SEARCH_DEBOUNCE_MS = 250;
const MIN_QUERY = 2;
let timer: ReturnType<typeof setTimeout> | null = null;

watch(q, (value) => {
  if (timer) clearTimeout(timer);
  const term = value.trim();
  const ticket = searchGuard.begin();
  searchError.value = '';
  pending.value = null;
  if (term.length < MIN_QUERY) { items.value = []; loading.value = false; return; }
  loading.value = true;
  timer = setTimeout(async () => {
    try {
      const found = await api.boards.candidates(props.boardId, term);
      if (searchGuard.isCurrent(ticket)) items.value = found;
    } catch (e) {
      if (!searchGuard.isCurrent(ticket)) return;
      items.value = [];
      searchError.value = e instanceof Error ? e.message : t('Не удалось найти задачи');
    } finally {
      if (searchGuard.isCurrent(ticket)) loading.value = false;
    }
  }, SEARCH_DEBOUNCE_MS);
});

watch(open, (v) => { if (!v) { q.value = ''; items.value = []; pending.value = null; } });

/** Щелчок по найденной задаче: закрытую в «чужую» колонку — только с ответом человека. */
function pick(c: BoardCandidate, event: MouseEvent): void {
  if (adding.value != null) return;
  const column = props.columns.find((x) => x.id === props.columnId);
  const task = {
    statusKey: c.statusKey ?? null, statusName: c.statusName,
    statusActive: c.statusActive ?? null, placed: c.placed === true,
  };
  const choices = column ? closedPlacementChoices(task, column, props.columns) : null;
  if (!choices || !column) { void add(c, props.columnId, false, event.currentTarget as HTMLElement); return; }
  pending.value = { candidate: c, choices, notice: closedPlacementNotice(task, column) };
}

function choose(choice: PlacementChoice): void {
  const c = pending.value?.candidate;
  pending.value = null;
  if (c) void add(c, choice.column.id, choice.kind === 'reopen');
}

/*
 * Добавить найденную задачу в колонку.
 *
 * Было (аудит QA 16.10.2026, M11): ошибки не ловили — щелчок ничего не делал,
 * крутилка гасла, и почему задача не встала на доску, было не понять. Стало:
 * причина в тосте, окно поиска остаётся открытым — можно повторить.
 */
async function add(c: BoardCandidate, columnId: number, reopen: boolean, trigger?: HTMLElement): Promise<void> {
  const column = props.columns.find(x => x.id === columnId);
  if (!column || adding.value != null) return;
  const dialog = blockerDialog.value;
  const id = c.id;
  const boardId = props.boardId;
  let submitted = false;
  adding.value = id;
  try {
    // Статус ведёт только первое размещение. У закрытой задачи остаётся вопрос о возврате в работу.
    const closing = !c.placed && c.statusActive !== false && c.statusKey !== 'done' && c.statusKey !== 'cancelled';
    if (closing && isDoneTarget(column) && !(await dialog?.ask(id, column.name))) return;
    if (dialog !== blockerDialog.value) return;
    let reasonProvided = true;
    const moved = await withOpenChildrenConsent(
      (closeChildren) => moveWithReopenConsent(
        async (opts) => {
          const res = await withReturnReasonPrompt(
            (returnAnswer) => {
              const consent = {
                ...(reopen ? { reopen: true } : {}),
                ...(closeChildren ? { closeChildren } : {}),
                ...opts,
                ...(returnAnswer ?? {}),
              };
              submitted = true;
              return api.boards.move(id, columnId, undefined, undefined, Object.keys(consent).length ? consent : undefined);
            },
            async () => (dialog === blockerDialog.value ? (await returnReasonDialog.value?.ask() ?? null) : null),
          );
          if (res === undefined) reasonProvided = false;
        },
        async (message, kind) => await confirmAction(message, consentHelp(kind)) && dialog === blockerDialog.value,
      ),
      async (message) => await confirmAction(message, CLOSE_WITH_CHILDREN_HELP) && dialog === blockerDialog.value,
    );
    // Новый поиск отменяет ожидание согласия, но не уже отправленную запись.
    if (!moved || !reasonProvided || boardId !== props.boardId) return;
    emit('added', id);
    if (dialog !== blockerDialog.value) return;
    if (columnId !== props.columnId) {
      const name = props.columns.find((x) => x.id === columnId)?.name ?? t('колонку её статуса');
      toast.success(t('Задача добавлена в «{v0}», статус «{v1}» не изменился', { v0: name, v1: c.statusName ?? t('прежний') }));
    }
    open.value = false;
  } catch (e) {
    if (boardId === props.boardId && (submitted || dialog === blockerDialog.value)) {
      toast.error(e instanceof Error ? e.message : t('Не удалось добавить задачу на доску'));
    }
  } finally {
    adding.value = null;
    await nextTick();
    if (trigger?.isConnected && dialog === blockerDialog.value) trigger.focus();
  }
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <slot />
    </PopoverTrigger>
    <PopoverContent class="w-80 p-0" align="start" @interact-outside="adding != null && $event.preventDefault()">
      <DevBlockedMoveDialog ref="blockerDialog" :key="`${boardId}:${columnId}:${q}`" />
      <DevReturnReasonDialog ref="returnReasonDialog" :key="`rr:${boardId}:${columnId}`" />
      <div class="border-b border-border p-2">
        <div class="relative">
          <Search class="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input v-model="q" class="h-8 pl-7 text-sm" :placeholder="t('Номер или часть названия')" />
        </div>
      </div>

      <!-- Закрытая задача: что будет и что выбрать (жучки №148, №158). -->
      <div v-if="pending" class="space-y-2 p-3" data-closed-choice>
        <p class="text-sm">
          <span class="text-[11px] tabular-nums text-muted-foreground" :title="boardNumberTitle(pending.candidate.seq, pending.candidate.id)">
            {{ boardCardKey(pending.candidate.seq, pending.candidate.id) }}
          </span>
          {{ pending.candidate.title }}
        </p>
        <p class="text-xs text-muted-foreground">{{ pending.notice }}</p>
        <div class="flex flex-col gap-1.5">
          <Button
            v-for="(choice, i) in pending.choices"
            :key="choice.kind"
            type="button"
            size="sm"
            :variant="i === 0 ? 'default' : 'outline'"
            class="justify-start"
            @click="choose(choice)"
          >{{ choiceLabel(choice) }}</Button>
          <Button type="button" size="sm" variant="ghost" class="justify-start" @click="pending = null">{{ t('Отмена') }}</Button>
        </div>
      </div>

      <div v-else class="max-h-72 overflow-y-auto p-1">
        <div v-if="loading" class="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
          <Loader2 class="size-3.5 animate-spin" /> {{ t('Ищем…') }} </div>
        <p v-else-if="q.trim().length < MIN_QUERY" class="px-2 py-3 text-xs text-muted-foreground"> {{ t('Введите хотя бы два знака') }} </p>
        <p v-else-if="searchError" class="px-2 py-3 text-xs text-destructive">
          {{ searchError }}
        </p>
        <p v-else-if="items.length === 0" class="px-2 py-3 text-xs text-muted-foreground"> {{ t('Ничего не нашлось') }} </p>
        <Button
          v-for="c in items"
          :key="c.id"
          type="button"
          variant="ghost"
          size="sm"
          class="flex h-auto w-full items-start justify-start gap-2 whitespace-normal rounded-md px-2 py-1.5 text-left text-sm font-normal hover:bg-muted focus-visible:focus-ring-inset disabled:opacity-50 motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :disabled="adding != null"
          @click="pick(c, $event)"
        >
          <span class="shrink-0 pt-0.5 text-[11px] tabular-nums text-muted-foreground" :title="boardNumberTitle(c.seq, c.id)">
            {{ boardCardKey(c.seq, c.id) }}
          </span>
          <span class="min-w-0 flex-1">
            <span class="line-clamp-2">{{ c.title }}</span>
            <span v-if="c.statusName" class="text-[11px] text-muted-foreground">{{ c.statusName }}</span>
          </span>
          <Loader2 v-if="adding === c.id" class="mt-0.5 size-3.5 shrink-0 animate-spin" />
        </Button>
      </div>
    </PopoverContent>
  </Popover>
</template>
