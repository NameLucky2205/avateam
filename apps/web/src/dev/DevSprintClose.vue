<script setup lang="ts">
// Закрытие доски-спринта прежнего вида: то же окно, что у спринта доски (GitLab #428).
// Доски вех закрывает DevReleaseCloseDialog.vue.
import { computed, ref } from 'vue';
import { toast } from '@/components/ui/sonner';
import { api, type Board, type BoardSummary, type CloseBoardSprintPayload } from '../api';
import DevSprintCloseDialog from './DevSprintCloseDialog.vue';
import { boardCloseTargets, nextSprintBoard } from './sprint-board-close';
import type { ClosingSprint } from './sprint-close-plan';
import { t as tr } from '@/i18n';

const props = defineProps<{
  open: boolean;
  board: Board;
  summary: BoardSummary | null;
  boards: Board[];
}>();
const emit = defineEmits<{ (e: 'update:open', v: boolean): void; (e: 'closed'): void }>();

const saving = ref(false);
const sprint = computed<ClosingSprint>(() => ({
  name: props.board.name,
  goal: props.board.goal ?? '',
  startsOn: props.board.startsOn,
  endsOn: props.board.endsOn,
  totalTasks: props.summary?.totalCards ?? 0,
  doneTasks: props.summary?.doneCards ?? 0,
  totalEstimate: props.summary?.totalPoints ?? 0,
  doneEstimate: props.summary?.donePoints ?? 0,
  retrospective: '',
  recordIds: null,
}));
const targets = computed(() => boardCloseTargets(props.board, props.boards));
const nextId = computed(() => nextSprintBoard(props.board, props.boards)?.id ?? null);

async function submit(payload: CloseBoardSprintPayload): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  try {
    const decisions = payload.decisions ?? [];
    const targetId = payload.targetSprintId ?? null;
    const result = await api.boards.close(props.board.id, targetId, payload.goalAchieved ?? null, decisions);
    const went = (to: string): number => decisions.filter((d) => d.to === to).length;
    const parts: Array<[string, number]> = [
      [tr('в «{v0}»', { v0: targets.value.find((t) => t.id === targetId)?.name ?? '' }), result.carriedCards],
      [tr('в бэклог'), went('backlog')], [tr('не делаем'), went('drop')],
    ];
    toast.success([tr('Спринт закрыт'), ...parts.filter(([, n]) => n > 0).map(([label, n]) => `${label} — ${n}`)].join(' · '));
    emit('closed');
    emit('update:open', false);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось закрыть спринт'));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <DevSprintCloseDialog
    :open="open" :board="board" :sprint="sprint" :cards="[]" :planned="targets" whole-board
    :default-target-id="nextId" :saving="saving"
    @close="emit('update:open', false)" @submit="submit"
  />
</template>
