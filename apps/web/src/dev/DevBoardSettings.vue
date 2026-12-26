<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
// Настройки существующей доски (запрос команды, №6 «нет редактирования доски»):
// имя, вид (спринт/постоянная), сроки и цель спринта. Закрытые доски сервер
// редактировать не даёт — их итог уже вошёл в скорость команды.
import { computed, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import { X } from '@/components/icons';
import { api, type Board, type EnableMoveOnStatusReport, type GitMrRule, type GitMrRuleEvent } from '../api';
import { currentUser } from '../auth';
import BoardKindPicker from './BoardKindPicker.vue';
import DevBoardMoveBatchModal from './DevBoardMoveBatchModal.vue';
import SettingsFrame from './SettingsFrame.vue';
import { missingText, parseCapacity, sprintMissing, type SprintMissing } from './sprint-view';
import { boardKindOf, type BoardKindValue } from './board-kind';
import { ESTIMATE_SCALE_OPTIONS, estimateScaleOf, type EstimateScale } from './estimate-scale';
import {
  DEFAULT_TASK_STATUS_OPTIONS, GIT_MR_EVENT_OPTIONS, mergeTaskStatusOptions, PRESET_GIT_MR_RULES,
  type TaskStatusOption,
} from './git-mr-rules';
import { t } from '@/i18n';

/** Проект, в который можно перенести доску. */
export interface ProjectOption { id: number; name: string }

const props = defineProps<{
  open: boolean;
  /** Форма на странице «Настройки проекта», а не окном (GitLab #397). */
  inline?: boolean;
  board: Board | null;
  /** Проекты для переноса: список слева, без «Без проекта». */
  projects?: ProjectOption[];
  /** Статусы задач (если переданы родителем); иначе подгружаются из типа «task». */
  taskStatuses?: TaskStatusOption[];
}>();
const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'updated', board: Board): void;
  (e: 'deleted', boardId: number): void;
}>();

const name = ref('');
const kind = ref<BoardKindValue>('sprint');
const startsOn = ref('');
const endsOn = ref('');
const goal = ref('');
const capacity = ref<string | number>('');
const estimateScale = ref<EstimateScale>('number');
const moveOnStatus = ref(true);
const autoCloseParent = ref(false);
const autoCloseChildren = ref(false);
const batchMoveOpen = ref(false);
const NO_STATUS_VALUE = '__none__';
const gitMrRules = ref<GitMrRule[] | null>(null);
const loadedStatuses = ref<TaskStatusOption[]>([]);
const isManager = computed(() => currentUser.value?.role === 'owner' || currentUser.value?.role === 'admin');
const saving = ref(false);
/*
 * Проект как строка: Select работает со строковыми значениями. «Без проекта» —
 * отдельный маркер, а не пустая строка: пустую reka-ui отводит под «выбор
 * сброшен» и пункт с таким значением создать не даёт.
 */
const NO_PROJECT_VALUE = '__none__';
const projectId = ref(NO_PROJECT_VALUE);

const statusOptions = computed<TaskStatusOption[]>(() =>
  mergeTaskStatusOptions(
    props.taskStatuses?.length ? props.taskStatuses : (loadedStatuses.value.length ? loadedStatuses.value : DEFAULT_TASK_STATUS_OPTIONS),
    props.board?.columns ?? [],
    gitMrRules.value,
  ),
);

const wasMissing = computed<SprintMissing[]>(() => {
  const b = props.board;
  return b?.kind === 'sprint' ? sprintMissing({ startsOn: b.startsOn, endsOn: b.endsOn, goal: b.goal ?? '', capacity: b.capacity ?? null }) : [];
});

const problem = computed<string>(() => {
  if (name.value.trim().length < 2) return t('Назовите доску');
  if (kind.value === 'sprint') {
    if (!startsOn.value || !endsOn.value) return t('У спринта должны быть даты начала и окончания');
    if (endsOn.value < startsOn.value) return t('Окончание раньше начала');
    const points = parseCapacity(capacity.value);
    if (points === undefined) return t('Ёмкость — число больше нуля, не больше 10 000');
    // Спринт, который завели до этого правила, сохраняется и неполным; стереть
    // заполненное или сделать спринтом доску без плана нельзя — как на сервере.
    const missing = sprintMissing({ startsOn: startsOn.value, endsOn: endsOn.value, goal: goal.value, capacity: points })
      .filter((m) => !wasMissing.value.includes(m));
    if (missing.length > 0) return t('У спринта не заполнено: {v0}', { v0: missingText(missing) });
  }
  if (gitMrRules.value && gitMrRules.value.some((r) => !r.branch.trim())) {
    return t('Укажите целевую ветку для каждого правила MR');
  }
  return '';
});

function applyPresetMrRules(): void {
  gitMrRules.value = PRESET_GIT_MR_RULES.map((r) => ({ ...r }));
}

function addMrRule(): void {
  const next: GitMrRule = { event: 'merged', branch: '*', statusKey: 'review' };
  gitMrRules.value = [...(gitMrRules.value ?? []), next];
}

function removeMrRule(index: number): void {
  if (!gitMrRules.value) return;
  gitMrRules.value = gitMrRules.value.filter((_r, i) => i !== index);
}

function resetMrRules(): void {
  gitMrRules.value = null;
}

function updateRuleEvent(index: number, event: string): void {
  if (!gitMrRules.value) return;
  if (event !== 'draft' && event !== 'opened' && event !== 'merged') return;
  gitMrRules.value = gitMrRules.value.map((r, i) => (i === index ? { ...r, event: event as GitMrRuleEvent } : r));
}

function updateRuleBranch(index: number, branch: string): void {
  if (!gitMrRules.value) return;
  gitMrRules.value = gitMrRules.value.map((r, i) => (i === index ? { ...r, branch } : r));
}

function updateRuleStatus(index: number, value: string): void {
  if (!gitMrRules.value) return;
  const statusKey = value === NO_STATUS_VALUE ? null : value;
  gitMrRules.value = gitMrRules.value.map((r, i) => (i === index ? { ...r, statusKey } : r));
}

async function loadTaskStatuses(): Promise<void> {
  if (props.taskStatuses?.length || loadedStatuses.value.length) return;
  if (typeof api.objectType !== 'function') return;
  try {
    const taskType = await api.objectType('task');
    const active = (taskType.statuses ?? []).map((s) => ({ key: s.key, name: s.name }));
    if (active.length) loadedStatuses.value = active;
  } catch {
    // Используем встроенный список статусов DEFAULT_TASK_STATUS_OPTIONS.
  }
}

function reset(): void {
  if (!props.open || !props.board) return;
  name.value = props.board.name;
  kind.value = boardKindOf(props.board.kind);
  startsOn.value = props.board.startsOn ?? '';
  endsOn.value = props.board.endsOn ?? '';
  goal.value = props.board.goal ?? '';
  capacity.value = props.board.capacity == null ? '' : String(props.board.capacity);
  estimateScale.value = estimateScaleOf(props.board.estimateScale);
  moveOnStatus.value = props.board.moveOnStatus !== false;
  autoCloseParent.value = props.board.autoCloseParent === true;
  autoCloseChildren.value = props.board.autoCloseChildren === true;
  projectId.value = props.board.projectId == null ? NO_PROJECT_VALUE : String(props.board.projectId);
  gitMrRules.value = props.board.gitMrRules ? props.board.gitMrRules.map((r) => ({ ...r })) : null;
  void loadTaskStatuses();
}
// На странице доску меняют, не закрывая форму, и открыта она сразу.
watch(() => [props.open, props.inline ? props.board?.id : null], reset, { immediate: props.inline });

async function save(): Promise<void> {
  if (problem.value || !props.board) return;
  saving.value = true;
  try {
    const normalizedRules = gitMrRules.value == null
      ? null
      : gitMrRules.value.map((r) => ({ event: r.event, branch: r.branch.trim(), statusKey: r.statusKey }));
    const updated = await api.boards.update(props.board.id, {
      name: name.value.trim(),
      // Перенос доски в другой проект — тем же сохранением, что имя и сроки.
      projectId: projectId.value === NO_PROJECT_VALUE ? null : Number(projectId.value),
      kind: kind.value,
      // Срок релиза продукта задают на самой доске; здесь его полей нет — и стирать его нельзя.
      ...(kind.value === 'sprint' ? { startsOn: startsOn.value, endsOn: endsOn.value }
        : props.board.release ? {} : { startsOn: null, endsOn: null }),
      goal: goal.value.trim() || null,
      ...(kind.value === 'sprint' ? { capacity: parseCapacity(capacity.value) ?? null } : {}),
      estimateScale: estimateScale.value,
      moveOnStatus: moveOnStatus.value,
      autoCloseParent: autoCloseParent.value,
      autoCloseChildren: autoCloseChildren.value,
      gitMrRules: normalizedRules,
    });
    toast.success(t('Доска обновлена'));
    emit('updated', updated);
    emit('update:open', false);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить доску'));
  } finally {
    saving.value = false;
  }
}

function onBatchMoveApplied(report: EnableMoveOnStatusReport): void {
  if (!props.board) return;
  const affected = report.boards.some((b) => b.boardId === props.board?.id);
  if (affected) moveOnStatus.value = true;
  emit('updated', affected ? { ...props.board, moveOnStatus: true } : props.board);
}

/**
 * Удалить доску. Спрашиваем с числом карточек: «удалить» звучит страшнее, чем
 * есть — задачи остаются в системе и найдутся поиском, пропадает раскладка по
 * колонкам. Для временного скрытия есть архив, о нём и напоминаем.
 */
async function remove(): Promise<void> {
  const board = props.board;
  if (!board) return;
  const ok = await confirmAction(t('Удалить доску «{v0}»?', { v0: board.name }), {
    effect: t('Доска и раскладка по колонкам будут удалены.'),
    scope: t('Размещения на выбранной доске. Сами задачи останутся в системе.'),
    undo: t('Восстановления раскладки нет. Для временного скрытия используйте архив досок.'),
  });
  if (!ok) return;
  saving.value = true;
  try {
    await api.boards.remove(board.id);
    toast.success(t('Доска удалена'));
    emit('deleted', board.id);
    emit('update:open', false);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить доску'));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <SettingsFrame
    :open="open" :inline="inline" :title="t('Настройки доски')"
    content-class="max-h-[85vh] overflow-y-auto sm:max-w-lg" footer-class="sm:justify-between"
    @update:open="(v) => emit('update:open', v)"
  >
      <div class="space-y-3">
        <div class="space-y-1.5">
          <Label for="bs-name">{{ t('Название') }}</Label>
          <Input id="bs-name" v-model="name" :autofocus="!inline" />
        </div>

        <!-- Перенос доски в другой проект: раньше он делался переписыванием
             префикса в названии, о чём нельзя было догадаться. -->
        <div class="space-y-1.5">
          <Label for="bs-project">{{ t('Проект') }}</Label>
          <Select v-model="projectId">
            <SelectTrigger id="bs-project" class="h-9 text-sm">
              <SelectValue :placeholder="t('Без проекта')" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem :value="NO_PROJECT_VALUE">{{ t('Без проекта') }}</SelectItem>
              <SelectItem v-for="p in props.projects ?? []" :key="p.id" :value="String(p.id)">
                {{ p.name }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div class="space-y-1.5">
          <Label>{{ t('Вид') }}</Label>
          <BoardKindPicker v-model="kind" />
        </div>

        <div v-if="kind === 'sprint'" class="grid grid-cols-2 gap-3">
          <div class="space-y-1.5">
            <Label for="bs-from">{{ t('Начало') }}</Label>
            <Input id="bs-from" v-model="startsOn" type="date" />
          </div>
          <div class="space-y-1.5">
            <Label for="bs-to">{{ t('Окончание') }}</Label>
            <Input id="bs-to" v-model="endsOn" type="date" />
          </div>
        </div>

        <div class="space-y-1.5">
          <Label for="bs-estimate-scale">{{ t('Шкала оценки') }}</Label>
          <Select v-model="estimateScale">
            <SelectTrigger id="bs-estimate-scale" class="h-9 text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="opt in ESTIMATE_SCALE_OPTIONS" :key="opt.value" :value="opt.value">
                {{ t(opt.label) }} — {{ t(opt.hint) }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div class="space-y-1.5">
          <!--
            Подпись была «Цель спринта», а поле есть у любой доски: на обычной
            доске плашка с целью висела над колонками, а в настройках её искали
            под словом «спринт» и не находили.
          -->
          <!--
            Подпись здесь длинная, поэтому она блочная, а не flex-строка, как
            у Label по умолчанию: во flex заголовок и пояснение делят ширину
            колонками, «Цель доски» ломается на два слова, а при leading-none
            строки идут вплотную и в браузерах с чуть большими метриками шрифта
            вторая строка ложится на поле ввода. Обычный поток переносит текст
            целиком и честно считает высоту.
          -->
          <Label for="bs-goal" class="block leading-snug">
            {{ kind === 'sprint' ? t('Цель спринта') : t('Цель доски') }}
            <span class="text-muted-foreground">— {{ kind === 'sprint' ? '' : t('необязательно, ') }}{{ t('показывается над колонками') }}</span>
          </Label>
          <Input id="bs-goal" v-model="goal" :placeholder="t('Что должно быть сделано к концу')" />
        </div>

        <div v-if="kind === 'sprint'" class="space-y-1.5">
          <Label for="bs-capacity">{{ t('Ёмкость, очков') }}</Label>
          <Input id="bs-capacity" v-model="capacity" inputmode="decimal" placeholder="40" />
          <p class="text-xs text-muted-foreground">{{ t('Сколько очков команда может взять за весь спринт.') }}</p>
        </div>

        <!-- Связь «статус ↔ колонка» (GitLab #336): для новых досок включена по умолчанию. -->
        <div class="space-y-2 rounded-md border border-border p-3" data-test="bs-move-on-status-section">
          <div class="text-sm font-medium">{{ t('Связь «статус ↔ колонка»') }}</div>
          <label class="flex cursor-pointer items-start gap-2 text-sm">
            <Checkbox
              id="bs-move-on-status"
              :model-value="moveOnStatus"
              class="-mt-0.5"
              data-test="bs-move-on-status"
              @update:model-value="moveOnStatus = $event === true"
            />
            <span class="leading-snug">{{ t('Переносить карточку в колонку статуса при смене статуса задачи') }}</span>
          </label>
          <div v-if="isManager" class="pt-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              class="h-auto min-h-7 max-w-full whitespace-normal px-2 py-1 text-left text-xs"
              data-test="bs-enable-move-all"
              @click="batchMoveOpen = true"
            > {{ t('Включить связь «статус ↔ колонка» на всех досках') }} </Button>
          </div>
        </div>

        <!-- Автозакрытие родителя и подзадач — единое правило для карточки и доски (GitLab #334). -->
        <div class="space-y-2 rounded-md border border-border p-3" data-test="bs-cascade-rules">
          <div class="text-sm font-medium">{{ t('Автозакрытие подзадач') }}</div>
          <label class="flex cursor-pointer items-start gap-2 text-sm">
            <Checkbox
              id="bs-auto-close-parent"
              :model-value="autoCloseParent"
              class="-mt-0.5"
              data-test="bs-auto-close-parent"
              @update:model-value="autoCloseParent = $event === true"
            />
            <span class="leading-snug">{{ t('Все подзадачи готовы → закрывать родителя') }}</span>
          </label>
          <label class="flex cursor-pointer items-start gap-2 text-sm">
            <Checkbox
              id="bs-auto-close-children"
              :model-value="autoCloseChildren"
              class="-mt-0.5"
              data-test="bs-auto-close-children"
              @update:model-value="autoCloseChildren = $event === true"
            />
            <span class="leading-snug">{{ t('Родитель готов → закрывать подзадачи') }}</span>
          </label>
          <p class="text-xs leading-snug text-muted-foreground"> {{ t('Действует одинаково и при смене статуса в карточке, и при перетаскивании на доске. Когда второе правило выключено, закрытие задачи с открытыми подзадачами запрашивает подтверждение.') }} </p>
        </div>

        <!-- Правила GitLab MR → статус по событию и целевой ветке (GitLab #355). -->
        <div class="space-y-2 rounded-md border border-border p-3" data-test="bs-git-mr-rules">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-sm font-medium">{{ t('Правила GitLab MR → статус') }}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              class="h-auto min-h-7 max-w-full whitespace-normal px-2 py-1 text-left text-xs"
              data-test="bs-git-mr-preset"
              @click="applyPresetMrRules"
            > {{ t('Стандартные: staging → На проверке, main → Выполнена') }} </Button>
          </div>
          <p class="text-xs leading-snug text-muted-foreground"> {{ t('Статус двигается только вперёд (назад — только руками) и только по закрывающим ссылкам (') }}<code>Fixes</code>/<code>Closes</code>/<code>{{ t('Закрывает') }}</code> {{ t('или ключ в ветке). Ссылки') }} <code>ref</code>/<code>{{ t('см.') }}</code> {{ t('статус не меняют.') }} </p>

          <p v-if="gitMrRules === null" class="text-xs text-muted-foreground" data-test="bs-git-mr-default-hint"> {{ t('Используются правила по умолчанию: черновик → «В работе», открыт или влит → «На проверке».') }} </p>

          <div v-else class="space-y-2">
            <div v-if="gitMrRules.length" class="grid grid-cols-[7.5rem_1fr_9rem_1.75rem] items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <span>{{ t('Событие MR') }}</span>
              <span>{{ t('Целевая ветка') }}</span>
              <span>{{ t('Статус') }}</span>
              <span class="sr-only">{{ t('Удалить') }}</span>
            </div>
            <p v-else class="text-xs text-muted-foreground"> {{ t('Список правил пуст — события MR не будут менять статус задач на этой доске.') }} </p>
            <div
              v-for="(rule, idx) in gitMrRules"
              :key="idx"
              class="grid grid-cols-[7.5rem_1fr_9rem_1.75rem] items-center gap-1.5"
              data-test="bs-git-mr-row"
            >
              <Select :model-value="rule.event" @update:model-value="(v) => updateRuleEvent(idx, String(v))">
                <SelectTrigger class="h-8 text-xs" :aria-label="t('Событие MR #{v0}', { v0: idx + 1 })">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="opt in GIT_MR_EVENT_OPTIONS" :key="opt.value" :value="opt.value">
                    {{ t(opt.label) }}
                  </SelectItem>
                </SelectContent>
              </Select>
              <Input
                :model-value="rule.branch"
                class="h-8 font-mono text-xs"
                placeholder="staging, main, release/*, *"
                :aria-label="t('Целевая ветка #{v0}', { v0: idx + 1 })"
                @update:model-value="(v) => updateRuleBranch(idx, String(v))"
              />
              <Select :model-value="rule.statusKey ?? NO_STATUS_VALUE" @update:model-value="(v) => updateRuleStatus(idx, String(v))">
                <SelectTrigger class="h-8 text-xs" :aria-label="t('Статус задачи #{v0}', { v0: idx + 1 })">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem :value="NO_STATUS_VALUE">{{ t('Без действия') }}</SelectItem>
                  <SelectItem v-for="st in statusOptions" :key="st.key" :value="st.key">
                    {{ st.name }}
                  </SelectItem>
                </SelectContent>
              </Select>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="rounded text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :aria-label="t('Удалить правило')"
                data-test="bs-git-mr-remove"
                @click="removeMrRule(idx)"
              >
                <X class="size-3.5" />
              </Button>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2 pt-1">
            <Button type="button" size="sm" variant="ghost" class="h-7 px-2 text-xs" data-test="bs-git-mr-add" @click="addMrRule"> {{ t('+ Добавить правило') }} </Button>
            <Button
              v-if="gitMrRules !== null"
              type="button"
              size="sm"
              variant="ghost"
              class="h-7 px-2 text-xs text-muted-foreground"
              data-test="bs-git-mr-reset"
              @click="resetMrRules"
            > {{ t('Сбросить к умолчаниям') }} </Button>
          </div>
        </div>

        <p v-if="problem" class="text-xs text-muted-foreground">{{ problem }}</p>
      </div>

    <template #footer>
        <!-- Удаление доски было только в API: убрать ненужную доску из
             интерфейса было нечем. Задачи при этом остаются в системе —
             исчезает доска, а не работа. -->
        <Button type="button" variant="ghost" size="default" class="text-destructive hover:text-destructive" :disabled="saving" @click="remove"> {{ t('Удалить доску') }} </Button>
        <div class="flex flex-wrap gap-2">
          <Button v-if="inline" type="button" variant="ghost" size="default" :disabled="saving" @click="reset">{{ t('Вернуть сохранённое') }}</Button>
          <Button v-else type="button" variant="ghost" size="default" @click="emit('update:open', false)">{{ t('Отмена') }}</Button>
          <Button type="button" variant="default" size="default" :disabled="!!problem || saving" data-test="bs-save" @click="save">{{ t('Сохранить') }}</Button>
        </div>
    </template>
  </SettingsFrame>

  <DevBoardMoveBatchModal
    v-model:open="batchMoveOpen"
    @applied="onBatchMoveApplied"
  />
</template>
