<script setup lang="ts">
/**
 * Экран доски «Вехи» (жучок №245, задача 61707) — как вехи GitLab.
 *
 * Было: вехи собирали из обычной доски — карточка «В4 Agentic» и её подзадачи.
 * На канбане видно «1/10» мелко на карточке, но не ход вехи и не ход доски, а
 * задачу в веху добавляли, только открыв карточку.
 * Стало: список вех с полосой хода и процентом, сводка доски сверху, задачи
 * вехи раскрываются под ней, и новую задачу пишут прямо в строку вехи.
 */
import { computed, ref } from 'vue';
import type { Board, BoardCard } from '../api';
import { api } from '../api';
import { toast } from '@/components/ui/sonner';
import { CalendarClock, CheckCircle2, ChevronDown, ChevronRight, Circle, Flag, Loader2, Lock, Plus } from '@/components/icons';
import { boardMilestoneProgress, milestonesOf, type Milestone } from './milestone-progress';
import { Button } from '@/components/ui/button';
import DevReleaseCard from './DevReleaseCard.vue';
import DevReleaseCloseDialog from './DevReleaseCloseDialog.vue';
import { t, intlLocale } from '@/i18n';

type Child = Awaited<ReturnType<typeof api.recordChildren>>[number];

const props = defineProps<{
  board: Board;
  cards: BoardCard[];
  /** Полный (неотфильтрованный) список карточек доски: подзадачи не становятся вехами при фильтре (#757). */
  allCards?: BoardCard[];
  /** Получены ли карточки: «Вех нет» говорим только про загруженную доску. */
  state?: 'loading' | 'error' | 'ready';
  /** Доступные доски для переноса хвоста при закрытии релиза. */
  boards?: Board[];
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  /** Состав вех изменился (добавили задачу) — доске пора перечитать карточки. */
  (e: 'changed'): void;
  /** Доска стала релизом продукта, сменились его версия или срок: перечитать доски. */
  (e: 'release-changed'): void;
  /** Открыть карточку релиза этой доски на экране «Релизы». */
  (e: 'open-release'): void;
  /** Релиз закрыт с переносом открытых задач. */
  (e: 'closed'): void;
}>();

const milestones = computed<Milestone[]>(() => milestonesOf(props.cards, undefined, props.allCards));
const total = computed(() => boardMilestoneProgress(milestones.value));
const hasAnyMilestones = computed(() => (
  props.allCards ? milestonesOf(props.allCards).length > 0 : milestones.value.length > 0
));
const canAdd = computed(() => !props.board.closedAt);
/** Релиз продукта закрывают в его карточке: там это может и ответственный (GitLab #392). */
const canCloseRelease = computed(() => !props.board.release && !props.board.closedAt && props.board.canManage !== false);
const closeDialogOpen = ref(false);

const open = ref<ReadonlySet<number>>(new Set());
const children = ref<ReadonlyMap<number, Child[]>>(new Map());
const loadingIds = ref<ReadonlySet<number>>(new Set());
const drafts = ref<Readonly<Record<number, string>>>({});
const savingId = ref<number | null>(null);

function withId(set: ReadonlySet<number>, id: number, on: boolean): ReadonlySet<number> {
  const next = new Set(set);
  if (on) next.add(id); else next.delete(id);
  return next;
}

async function loadChildren(id: number): Promise<void> {
  loadingIds.value = withId(loadingIds.value, id, true);
  try {
    const list = await api.recordChildren(id);
    children.value = new Map([...children.value, [id, list]]);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось загрузить задачи вехи'));
  } finally {
    loadingIds.value = withId(loadingIds.value, id, false);
  }
}

async function toggle(m: Milestone): Promise<void> {
  const id = m.card.id;
  const willOpen = !open.value.has(id);
  open.value = withId(open.value, id, willOpen);
  if (willOpen) await loadChildren(id);
}

/**
 * Задача создаётся подзадачей вехи и встаёт в первую колонку этой доски.
 * Без места на доске её не видно тем, кто планирует работу; первая колонка
 * («Бэклог») статус новой задачи не меняет. На экране вех она показывается под
 * своей вехой, а не отдельной вехой.
 */
async function addTask(m: Milestone): Promise<void> {
  const title = (drafts.value[m.card.id] ?? '').trim();
  if (!title || savingId.value != null) return;
  savingId.value = m.card.id;
  try {
    const created = await api.createRecord({
      objectTypeKey: 'task', title, parentId: m.card.id,
      assigneeIds: [], data: { _dev: true }, dueAt: m.card.dueAt,
    });
    drafts.value = { ...drafts.value, [m.card.id]: '' };
    const first = props.board.columns[0];
    if (first) {
      await api.boards.move(created.id, first.id).catch(() => {
        toast.info(t('Задача добавлена в веху, но на доску не встала — положите её вручную'));
      });
    }
    await loadChildren(m.card.id);
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось добавить задачу'));
  } finally {
    savingId.value = null;
  }
}

function setDraft(id: number, value: string): void {
  drafts.value = { ...drafts.value, [id]: value };
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(intlLocale(), { day: '2-digit', month: 'short', year: 'numeric' });
}

function progressLabel(m: Milestone): string {
  if (m.total === 0) return m.complete ? t('закрыта') : t('задач нет');
  return t('{v0} из {v1} · {v2} %', { v0: m.done, v1: m.total, v2: m.percent });
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-auto">
    <!-- Карточка релиза живёт на экране «Релизы» (GitLab #392); здесь — его вехи. -->
    <div v-if="board.release" class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border px-3 py-2.5 text-sm" data-test="milestones-release">
      <p class="min-w-0 flex-1 basis-60 text-muted-foreground">{{ t('Вехи релиза «') }}{{ board.release.version ? `${board.name} · ${board.release.version}` : board.name }}{{ t('». Ход, все задачи и закрытие — в его карточке.') }}</p>
      <Button type="button" size="sm" variant="outline" data-test="milestones-open-release" @click="emit('open-release')">{{ t('Карточка релиза') }}</Button>
    </div>
    <DevReleaseCard v-else-if="board.projectIsProduct" class="shrink-0" :board="board" :cards="allCards ?? cards" @changed="emit('release-changed')" />

    <!-- Сводка доски: ход всех вех сразу -->
    <section
      v-if="milestones.length"
      :aria-label="t('Ход вех')"
      class="rounded-lg border border-border px-3 py-2"
    >
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span class="font-semibold">{{ t('Вехи:') }} {{ total.milestonesDone }} {{ t('из') }} {{ total.milestones }} {{ t('закрыты') }}</span>
        <span class="text-muted-foreground">{{ t('задачи') }} {{ total.tasksDone }} {{ t('из') }} {{ total.tasks }} · {{ total.percent }} %</span>
        <Button
          v-if="canCloseRelease"
          type="button"
          variant="outline"
          size="xs"
          data-test="milestones-close-release"
          class="ml-auto h-auto gap-1 rounded-md px-2 py-0.5 text-xs shadow-none [&_svg:not(.v5b-glass-icon)]:size-3"
          @click="closeDialogOpen = true"
        >
          <Lock class="size-3" /> {{ t('Закрыть релиз') }} </Button>
      </div>
      <div
        class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted"
        role="progressbar" :aria-valuenow="total.percent" aria-valuemin="0" aria-valuemax="100"
        :aria-label="t('Закрыто задач всех вех')"
      >
        <div class="h-full rounded-full bg-primary" :style="{ width: `${total.percent}%` }"></div>
      </div>
    </section>

    <p v-if="state === 'ready' && !milestones.length" class="px-2 py-6 text-center text-sm text-muted-foreground"> {{ hasAnyMilestones ? t('Под этот отбор ничего не подходит.') : t('Вех пока нет. Добавьте на доску задачу — она станет вехой, а её подзадачи — задачами вехи.') }} </p>

    <ul class="flex flex-col gap-2">
      <li
        v-for="m in milestones"
        :key="m.card.id"
        class="rounded-lg border border-border"
        :class="m.complete ? 'bg-muted/40' : ''"
      >
        <div class="flex items-start gap-2 px-3 py-2">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="mt-0.5 size-5 shrink-0 rounded text-muted-foreground hover:bg-muted"
            :aria-expanded="open.has(m.card.id)"
            :aria-label="open.has(m.card.id) ? t('Свернуть задачи вехи') : t('Показать задачи вехи')"
            @click="toggle(m)"
          >
            <ChevronDown v-if="open.has(m.card.id)" class="size-4" />
            <ChevronRight v-else class="size-4" />
          </Button>

          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Flag class="size-3.5 shrink-0" :class="m.complete ? 'text-status-success-fg' : 'text-muted-foreground'" />
              <Button
                type="button"
                variant="link"
                size="xs"
                class="h-auto min-w-0 max-w-full justify-start p-0 text-left text-sm font-medium text-foreground"
                :class="m.complete ? 'text-muted-foreground line-through' : ''"
                @click="emit('open-record', m.card.id)"
              ><span class="truncate">{{ m.card.title }}</span></Button>
              <span class="rounded bg-muted px-1.5 py-px text-xs text-muted-foreground">{{ m.card.statusName ?? '—' }}</span>
              <span
                v-if="m.card.dueAt"
                class="inline-flex items-center gap-1 text-xs"
                :class="m.overdue ? 'font-medium text-status-danger-fg' : 'text-muted-foreground'"
              >
                <CalendarClock class="size-3" />
                {{ shortDate(m.card.dueAt) }}<template v-if="m.overdue"> {{ t('· просрочена') }}</template>
              </span>
            </div>

            <div class="mt-1.5 flex items-center gap-2">
              <div
                class="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted"
                role="progressbar" :aria-valuenow="m.percent" aria-valuemin="0" aria-valuemax="100"
                :aria-label="t('Ход вехи «{v0}»', { v0: m.card.title })"
              >
                <div
                  class="h-full rounded-full"
                  :class="m.complete ? 'bg-status-success-fg' : m.overdue ? 'bg-status-danger-fg' : 'bg-primary'"
                  :style="{ width: `${m.percent}%` }"
                ></div>
              </div>
              <span class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ progressLabel(m) }}</span>
            </div>
          </div>
        </div>

        <!-- Задачи вехи -->
        <div v-if="open.has(m.card.id)" class="border-t border-border/60 px-3 py-2 pl-10">
          <p v-if="loadingIds.has(m.card.id) && !children.get(m.card.id)" class="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Loader2 class="size-3.5 animate-spin" /> {{ t('Загружаю задачи вехи…') }} </p>
          <ul v-else class="flex flex-col">
            <li v-for="ch in children.get(m.card.id) ?? []" :key="ch.id">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="flex h-auto w-full justify-start gap-2 rounded px-1 py-1 text-left text-sm font-normal hover:bg-row-hover motion-safe:active:translate-y-0"
                @click="emit('open-record', ch.id)"
              >
                <CheckCircle2 v-if="ch.statusActive === false" class="size-4 shrink-0 text-status-success-fg" />
                <Circle v-else class="size-4 shrink-0 text-muted-foreground" />
                <span class="min-w-0 flex-1 truncate" :class="ch.statusActive === false ? 'text-muted-foreground line-through' : ''">{{ ch.title }}</span>
                <span class="shrink-0 text-xs text-muted-foreground">{{ ch.statusName ?? '' }}</span>
                <span v-if="ch.assignees.length" class="hidden shrink-0 truncate text-xs text-muted-foreground sm:inline">
                  {{ ch.assignees.map((a) => a.name).join(', ') }}
                </span>
              </Button>
            </li>
            <li v-if="!(children.get(m.card.id) ?? []).length" class="px-1 py-1 text-xs text-muted-foreground"> {{ t('В вехе пока нет задач.') }} </li>
          </ul>

          <form v-if="canAdd" class="mt-1 flex items-center gap-1.5" @submit.prevent="addTask(m)">
            <Plus class="size-4 shrink-0 text-muted-foreground" />
            <input
              :value="drafts[m.card.id] ?? ''"
              class="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-sm outline-none placeholder:text-muted-foreground focus:border-primary"
              :placeholder="t('Задача в веху — Enter, чтобы добавить')"
              :aria-label="t('Новая задача в веху «{v0}»', { v0: m.card.title })"
              :disabled="savingId === m.card.id"
              maxlength="500"
              @input="setDraft(m.card.id, ($event.target as HTMLInputElement).value)"
            />
            <Loader2 v-if="savingId === m.card.id" class="size-4 animate-spin text-muted-foreground" />
          </form>
        </div>
      </li>
    </ul>

    <DevReleaseCloseDialog
      v-if="closeDialogOpen"
      v-model:open="closeDialogOpen"
      :board="board"
      :boards="boards"
      @closed="emit('closed')"
    />
  </div>
</template>
