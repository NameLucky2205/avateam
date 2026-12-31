<script setup lang="ts">
// Окно «Закрыть спринт» (GitLab #405): решение по каждой незаконченной задаче — дальше,
// в бэклог или не делаем. Окно одно и для спринта доски, и для доски-спринта (DevSprintClose.vue).
import { computed, ref, watch } from 'vue';
import { SPRINT_DROP_REASONS, type SprintDropReasonKey } from '@avateam/shared';
import { api, type Board, type BoardCard, type CloseBoardSprintPayload, type SprintFacts } from '../api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import { intoSprint, ofPoints, points, pointsText, sprintDates, tasksText } from './backlog-rows';
import {
  closeDecisions, closeProblem, closeRows, closeTotals, suggestChoice, type CloseChoice, type CloseTarget, type CloseTo, type ClosingSprint,
} from './sprint-close-plan';
import { t as tr, tp } from '@/i18n';

const props = defineProps<{
  open: boolean;
  board: Board;
  sprint: ClosingSprint | null;
  /** Карточки с экрана — запас, если полный список не загрузился. */
  cards: readonly BoardCard[];
  planned: readonly CloseTarget[];
  /** Имя для нового спринта, если запланированного нет. */
  suggestedName?: string;
  /**
   * Закрывают доску-спринт: задачи уходят на другую доску проекта. Новую отсюда не завести
   * (ей нужны даты, цель и ёмкость), а выводы команды хранить негде.
   */
  wholeBoard?: boolean;
  /** Куда переносить, пока не выбрали сами; для доски-спринта null — пусть выберут. */
  defaultTargetId?: number | null;
  saving: boolean;
}>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'submit', payload: CloseBoardSprintPayload): void }>();

const NEW_SPRINT = 'new';
const target = ref<number | typeof NEW_SPRINT | null>(NEW_SPRINT);
const newName = ref('');
const goalAchieved = ref(true);
const retro = ref('');
const loading = ref(false);
const factsFailed = ref(false);
/** Список задач доски-спринта не загрузился: закрывать вслепую нельзя, иначе все уйдут без решения. */
const cardsFailed = ref(false);
const allCards = ref<readonly BoardCard[]>([]);
const facts = ref<SprintFacts | null>(null);
const choices = ref<Map<number, CloseChoice>>(new Map());
let generation = 0;

const rows = computed(() => (props.sprint ? closeRows(props.sprint, allCards.value, props.board, facts.value) : []));
const rowPoints = computed(() => rows.value.reduce((n, r) => n + r.points, 0));
const targetSprint = computed(() => props.planned.find((s) => s.id === target.value) ?? null);
const targetName = computed(() => targetSprint.value?.name
  ?? (props.wholeBoard ? tr('Следующий спринт') : newName.value.trim() || tr('Новый спринт')));
/** Переносить некуда: у проекта нет другой открытой доски. */
const noTargets = computed(() => props.wholeBoard === true && props.planned.length === 0);
const targetOptions = computed(() => [
  ...props.planned.map((s) => ({ value: s.id, label: [s.name, sprintDates(s)].filter(Boolean).join(' · ') })),
  ...(props.wholeBoard ? [] : [{ value: NEW_SPRINT as typeof NEW_SPRINT, label: tr('Новый спринт…') }]),
]);
const totals = computed(() => closeTotals(rows.value, choices.value, {
  name: targetName.value, sprint: targetSprint.value, ...(props.wholeBoard ? { noSprintHint: tr('доска не выбрана') } : {}),
}).filter((t) => t.to !== 'sprint' || !noTargets.value));
const problem = computed(() => {
  if (cardsFailed.value) return tr('Не удалось загрузить задачи. Откройте окно ещё раз');
  if (target.value === null && rows.value.some((r) => choiceOf(r.id).to === 'sprint')) return tr('Выберите, на какую доску перенести задачи');
  return closeProblem(rows.value, choices.value, target.value === NEW_SPRINT ? newName.value : null);
});
const headline = computed(() => {
  const s = props.sprint;
  if (!s) return '';
  const done = tr('сделано {v0} из {v1} {v2}', { v0: s.doneTasks, v1: s.totalTasks, v2: tp(s.totalTasks, ['задачи', 'задач', 'задач'], ['task', 'tasks']) });
  return [sprintDates(s), s.totalEstimate > 0 ? tr('{v0}, {v1} из {v2}', { v0: done, v1: points(s.doneEstimate), v2: ofPoints(s.totalEstimate) }) : done].filter(Boolean).join(' · ');
});
const OPTIONS = computed<Array<{ to: CloseTo; label: string }>>(() => [
  ...(noTargets.value ? [] : [{ to: 'sprint' as const, label: intoSprint(targetName.value) }]), { to: 'backlog', label: tr('В бэклог') }, { to: 'drop', label: tr('Не делаем') },
]);

watch(() => props.open, async (open) => {
  const current = ++generation;
  if (!open || !props.sprint) return;
  target.value = props.wholeBoard ? props.defaultTargetId ?? null : props.planned[0]?.id ?? NEW_SPRINT;
  newName.value = props.suggestedName ?? '';
  goalAchieved.value = true;
  retro.value = props.sprint.retrospective || '';
  loading.value = true;
  // На экране могут быть только «мои» карточки, а спринт закрывают целиком.
  const [cards, loaded] = await Promise.allSettled([api.boards.cards(props.board.id, true), api.devSprints.facts(props.board.id)]);
  if (current !== generation) return;
  allCards.value = cards.status === 'fulfilled' ? cards.value : props.cards;
  facts.value = loaded.status === 'fulfilled' ? loaded.value : null;
  factsFailed.value = loaded.status === 'rejected';
  cardsFailed.value = props.wholeBoard === true && cards.status === 'rejected';
  choices.value = new Map(rows.value.map((r) => [r.id, noTargets.value ? { to: 'backlog', reason: null, note: '' } : suggestChoice(r)]));
  loading.value = false;
}, { immediate: true });

const choiceOf = (id: number): CloseChoice => choices.value.get(id) ?? { to: 'sprint', reason: null, note: '' };
function patch(id: number, value: Partial<CloseChoice>): void {
  choices.value = new Map(choices.value).set(id, { ...choiceOf(id), ...value });
}
function setAll(to: CloseTo): void {
  choices.value = new Map(rows.value.map((r) => [r.id, { ...choiceOf(r.id), to }]));
}
const pickReason = (id: number, reason: SprintDropReasonKey): void => patch(id, { reason });

function submit(): void {
  if (!props.sprint || loading.value || props.saving || problem.value) return;
  emit('submit', {
    ...(typeof target.value === 'number'
      ? { carryTo: 'next_sprint', targetSprintId: target.value }
      : props.wholeBoard ? { carryTo: 'backlog' } : { carryTo: 'new_sprint', newSprintName: newName.value.trim() || null }),
    goalAchieved: props.sprint.goal.trim() ? goalAchieved.value : null,
    retrospective: retro.value.trim() || null,
    decisions: closeDecisions(rows.value, choices.value),
  });
}
</script>

<template>
  <Dialog :open="open && sprint != null" @update:open="(v) => { if (!v) emit('close'); }">
    <DialogContent class="sm:max-w-[960px]" :description="tr('Решение по каждой незаконченной задаче спринта')">
      <DialogHeader>
        <DialogTitle>{{ tr('Закрыть «') }}{{ sprint?.name }}»</DialogTitle>
        <p class="text-sm text-muted-foreground" data-test="sprint-close-headline">{{ headline }}</p>
      </DialogHeader>

      <div v-if="sprint" class="flex flex-col gap-4 text-sm" data-test="sprint-close-dialog">
        <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-border pb-4">
          <div class="min-w-0">
            <p class="text-xs text-muted-foreground">{{ tr('Цель спринта') }}</p>
            <p class="break-words font-medium">{{ sprint.goal.trim() || tr('Не была указана') }}</p>
          </div>
          <div v-if="sprint.goal.trim()" role="radiogroup" :aria-label="tr('Цель спринта')" class="flex flex-wrap gap-4">
            <label class="flex min-h-6 cursor-pointer items-center gap-2">
              <input v-model="goalAchieved" type="radio" name="sprint-close-goal" :value="true" class="size-4 accent-primary" data-test="sprint-close-goal-achieved" />{{ tr('Достигнута') }} </label>
            <label class="flex min-h-6 cursor-pointer items-center gap-2">
              <input v-model="goalAchieved" type="radio" name="sprint-close-goal" :value="false" class="size-4 accent-primary" data-test="sprint-close-goal-missed" />{{ tr('Не достигнута') }} </label>
          </div>
        </div>

        <p v-if="loading" class="py-6 text-center text-muted-foreground" role="status">{{ tr('Собираем незаконченные задачи…') }}</p>
        <p v-else-if="rows.length === 0 && !cardsFailed" class="rounded-lg bg-muted/60 px-3.5 py-3 text-muted-foreground" data-test="sprint-close-all-done"> {{ tr('Незаконченных задач нет — переносить нечего.') }} </p>
        <template v-else-if="!cardsFailed">
          <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <h3 class="font-semibold"> {{ tr('Не закончено ·') }} {{ tasksText(rows.length) }}<template v-if="rowPoints > 0">, {{ pointsText(rowPoints) }}</template>
            </h3>
            <div class="flex flex-wrap items-center gap-2">
              <template v-if="noTargets">
                <span class="text-xs text-muted-foreground" data-test="sprint-close-no-targets">{{ tr('Следующего спринта нет. Заведите его заранее, если задачи идут дальше') }}</span>
              </template>
              <span v-else class="text-xs text-muted-foreground">{{ wholeBoard ? tr('Куда дальше') : tr('Следующий спринт') }}</span>
              <DevSelect v-if="!noTargets" v-model="target" :placeholder="tr('Выберите доску')" :options="targetOptions" :aria-label="wholeBoard ? tr('Куда дальше') : tr('Следующий спринт')" data-test="sprint-close-target-select" class="h-8 w-auto max-w-64 text-sm" />
              <Input
                v-if="target === NEW_SPRINT" v-model="newName" maxlength="200" :aria-label="tr('Название нового спринта')"
                :placeholder="tr('Название')" class="h-8 w-40 text-sm" data-test="sprint-close-new-name"
              />
              <span class="text-xs text-muted-foreground">{{ tr('Всем сразу') }}</span>
              <Button v-if="!noTargets" type="button" size="sm" variant="ghost" class="max-w-48" data-test="sprint-close-all-sprint" @click="setAll('sprint')"><span class="truncate">{{ intoSprint(targetName) }}</span></Button>
              <Button type="button" size="sm" variant="ghost" data-test="sprint-close-all-backlog" @click="setAll('backlog')">{{ tr('В бэклог') }}</Button>
            </div>
          </div>
          <p v-if="factsFailed" class="text-xs text-muted-foreground" data-test="sprint-close-facts-error"> {{ tr('Не удалось посчитать переносы и возвраты. Закрыть спринт можно и без них.') }} </p>

          <ul class="rounded-lg border border-border" data-test="sprint-close-rows">
            <li
              v-for="row in rows" :key="row.id" :data-test="`sprint-close-row-${row.id}`"
              class="border-b border-border px-3.5 py-2 last:border-b-0"
            >
              <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
                <div class="min-w-0 flex-1 basis-64">
                  <p class="break-words font-medium">{{ row.title }}</p>
                  <p class="text-xs text-muted-foreground">{{ row.meta }}</p>
                </div>
                <div v-if="row.badges.length" class="flex flex-wrap gap-1.5">
                  <DevTag v-for="b in row.badges" :key="b.key" :tone="b.tone" :title="b.hint">{{ b.label }}</DevTag>
                </div>
                <div role="group" :aria-label="tr('Что делаем: {v0}', { v0: row.title })" class="flex flex-wrap gap-1.5">
                  <Button
                    v-for="o in OPTIONS" :key="o.to" type="button" variant="outline" size="xs"
                    :selected="choiceOf(row.id).to === o.to" :aria-pressed="choiceOf(row.id).to === o.to"
                    :disabled="o.to === 'drop' && !row.canChange"
                    :title="o.to === 'drop' && !row.canChange ? tr('Нет права менять эту задачу') : undefined"
                    class="h-auto max-w-44 rounded-full px-2.5 py-0.5 text-sm font-normal max-sm:min-h-7 max-sm:px-2 max-sm:text-xs disabled:pointer-events-auto disabled:cursor-not-allowed"
                    :data-test="`sprint-close-${o.to}-${row.id}`"
                    @click="patch(row.id, { to: o.to })"
                  ><span class="truncate">{{ o.label }}</span></Button>
                </div>
              </div>
              <div v-if="choiceOf(row.id).to === 'drop'" class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-muted/60 px-3 py-2">
                <div role="group" :aria-label="tr('Почему не делаем: {v0}', { v0: row.title })" class="flex flex-wrap items-center gap-1.5">
                  <span class="mr-1 text-xs font-medium">{{ tr('Почему') }}</span>
                  <Button
                    v-for="r in SPRINT_DROP_REASONS" :key="r.key" type="button" variant="outline" size="xs"
                    :selected="choiceOf(row.id).reason === r.key" :aria-pressed="choiceOf(row.id).reason === r.key"
                    class="h-auto rounded-full px-2.5 py-0.5 text-sm font-normal"
                    :data-test="`sprint-close-reason-${r.key}-${row.id}`"
                    @click="pickReason(row.id, r.key)"
                  >{{ tr(r.label) }}</Button>
                </div>
                <Input
                  v-if="choiceOf(row.id).reason === 'other'" :model-value="choiceOf(row.id).note" maxlength="500"
                  :aria-label="tr('Пояснение: {v0}', { v0: row.title })" :placeholder="tr('Пояснение, если нужно')" class="h-8 min-w-40 flex-1 text-sm"
                  :data-test="`sprint-close-note-${row.id}`" @update:model-value="patch(row.id, { note: String($event) })"
                />
                <p class="text-xs text-muted-foreground sm:ml-auto">
                  <template v-if="row.openChildren > 0">{{ tr('Вместе с открытыми подзадачами:') }} {{ row.openChildren }}. </template>{{ tr('Уйдёт в архив, вернуть можно в любой момент') }} </p>
              </div>
            </li>
          </ul>

          <dl class="grid gap-3 sm:grid-cols-3" data-test="sprint-close-totals">
            <div v-for="t in totals" :key="t.to" class="min-w-0 rounded-lg bg-muted/60 px-3.5 py-2.5" :data-test="`sprint-close-total-${t.to}`">
              <dt class="truncate text-xs text-muted-foreground">{{ t.title }}</dt>
              <dd class="font-semibold">{{ t.value }}</dd>
              <dd class="text-xs" :class="t.over ? 'text-status-warning-fg' : 'text-muted-foreground'">{{ t.hint }}</dd>
            </div>
          </dl>
        </template>

        <div v-if="!wholeBoard" class="flex flex-col gap-1.5">
          <Label for="sprint-close-retro">{{ tr('Что запомнить команде') }}</Label>
          <Textarea id="sprint-close-retro" v-model="retro" maxlength="10000" class="min-h-[72px]" data-test="sprint-close-retro" />
          <p class="text-xs text-muted-foreground">{{ tr('Необязательно. Останется в итогах спринта вместе с решением по каждой задаче.') }}</p>
        </div>
      </div>

      <DialogFooter class="items-center">
        <p v-if="problem && !loading" class="mr-auto text-xs text-muted-foreground" role="status" data-test="sprint-close-problem">{{ problem }}</p>
        <Button type="button" variant="outline" size="default" :disabled="saving" @click="emit('close')">{{ tr('Отмена') }}</Button>
        <Button type="button" variant="default" size="default" data-test="sprint-close-submit" :disabled="loading || saving || problem != null" @click="submit">
          {{ saving ? tr('Закрываем…') : tr('Закрыть спринт') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
