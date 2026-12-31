<script setup lang="ts">
/*
 * Автоматизация доски — отдельно от имени, сроков и цели.
 *
 * Было: выключатель автопереноса жил галочкой в конце «Настроек доски», между
 * целью спринта и кнопкой «Удалить», и о нём не знали: закрытая задача сама
 * уезжала из «В работе» в «Готово», и это читалось как поведение, которое
 * нельзя отключить.
 * Стало: своя кнопка «Автоматизация» на панели доски и свой диалог; правила
 * подписаны тем, что они делают, и видно, включены ли они сейчас.
 * Почему: жучок №75 (задача №60669, 16.10.2026) + GitLab #159 (авто-архив
 * выполненных и авто-отмена залежавшихся задач через N дней).
 */
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import { currentUser } from '../auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/sonner';
import { api, type Board } from '../api';
import { taskSettingsRequest } from '../tasks/task-settings-api';
import SettingsFrame from './SettingsFrame.vue';
import { t } from '@/i18n';

interface BoardStaleRules {
  autoArchiveDays: number | null;
  autoCancelDays: number | null;
}

const DEFAULT_ARCHIVE_DAYS = 14;
const DEFAULT_CANCEL_DAYS = 30;
const MIN_DAYS = 1;
const MAX_DAYS = 365;

const props = defineProps<{
  open: boolean;
  /** Форма на странице «Настройки проекта», а не окном: правила проекта там стоят рядом (GitLab #397). */
  inline?: boolean;
  board: Board | null;
}>();
const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'updated', board: Board): void;
}>();

const ProjectRules = defineAsyncComponent(() => import('../workflows/ProjectRules.vue'));
const showProject = ref(false);
const projectId = computed(() => {
  if (props.inline) return null;
  const user = currentUser.value;
  return user?.isStaff && (user.role === 'owner' || user.role === 'admin') ? props.board?.projectId : null;
});
const moveOnStatus = ref(false);
const autoArchiveEnabled = ref(false);
const autoArchiveDays = ref<number>(DEFAULT_ARCHIVE_DAYS);
const autoCancelEnabled = ref(false);
const autoCancelDays = ref<number>(DEFAULT_CANCEL_DAYS);
const loadingRules = ref(false);
const staleRulesLoaded = ref(false);
const rulesError = ref('');
const saving = ref(false);
const reconciling = ref(false);
const reconcileError = ref('');
const plan = ref<{ hash: string; readonly: boolean; moves: Array<{ id: number; title: string; targetName: string }>; newColumns: Array<{ name: string }> } | null>(null);
const lastBatch = ref<string | null>(null);
let rulesLoadSeq = 0;

function validDays(n: number): boolean {
  return Number.isInteger(n) && n >= MIN_DAYS && n <= MAX_DAYS;
}

async function loadStaleRules(boardId: number): Promise<void> {
  const seq = ++rulesLoadSeq;
  loadingRules.value = true;
  staleRulesLoaded.value = false;
  rulesError.value = '';
  try {
    const rules = await taskSettingsRequest<BoardStaleRules | undefined>(`boards/${boardId}/stale-automation`);
    if (seq !== rulesLoadSeq || !rules) return;
    autoArchiveEnabled.value = rules.autoArchiveDays != null;
    autoArchiveDays.value = rules.autoArchiveDays ?? DEFAULT_ARCHIVE_DAYS;
    autoCancelEnabled.value = rules.autoCancelDays != null;
    autoCancelDays.value = rules.autoCancelDays ?? DEFAULT_CANCEL_DAYS;
    staleRulesLoaded.value = true;
  } catch (e) {
    if (seq !== rulesLoadSeq) return;
    staleRulesLoaded.value = false;
    rulesError.value = e instanceof Error ? e.message : t('Не удалось загрузить правила архива и отмены');
  } finally {
    if (seq === rulesLoadSeq) loadingRules.value = false;
  }
}

function reset(): void {
  showProject.value = false;
  if (!props.open || !props.board) return;
  moveOnStatus.value = props.board.moveOnStatus === true;
  staleRulesLoaded.value = false;
  autoArchiveEnabled.value = false;
  autoArchiveDays.value = DEFAULT_ARCHIVE_DAYS;
  autoCancelEnabled.value = false;
  autoCancelDays.value = DEFAULT_CANCEL_DAYS;
  plan.value = null; reconcileError.value = ''; lastBatch.value = null; rulesError.value = '';
  void loadStaleRules(props.board.id);
}
watch([() => props.open, () => props.board?.id], reset, { immediate: true });

function toggleAutoArchive(): void {
  if (loadingRules.value || !staleRulesLoaded.value) return;
  autoArchiveEnabled.value = !autoArchiveEnabled.value;
  if (autoArchiveEnabled.value && !validDays(autoArchiveDays.value)) {
    autoArchiveDays.value = DEFAULT_ARCHIVE_DAYS;
  }
}

function toggleAutoCancel(): void {
  if (loadingRules.value || !staleRulesLoaded.value) return;
  autoCancelEnabled.value = !autoCancelEnabled.value;
  if (autoCancelEnabled.value && !validDays(autoCancelDays.value)) {
    autoCancelDays.value = DEFAULT_CANCEL_DAYS;
  }
}

async function save(): Promise<void> {
  if (!props.board) return;
  const saveStale = staleRulesLoaded.value;
  const archiveDays = autoArchiveEnabled.value ? Number(autoArchiveDays.value) : null;
  const cancelDays = autoCancelEnabled.value ? Number(autoCancelDays.value) : null;
  if (saveStale) {
    if (archiveDays != null && !validDays(archiveDays)) {
      rulesError.value = t('Срок авто-архива должен быть от {v0} до {v1} дней', { v0: MIN_DAYS, v1: MAX_DAYS });
      return;
    }
    if (cancelDays != null && !validDays(cancelDays)) {
      rulesError.value = t('Срок авто-отмены должен быть от {v0} до {v1} дней', { v0: MIN_DAYS, v1: MAX_DAYS });
      return;
    }
  }
  saving.value = true;
  if (saveStale) rulesError.value = '';
  try {
    const [updated] = await Promise.all([
      api.boards.update(props.board.id, { moveOnStatus: moveOnStatus.value }),
      ...(saveStale
        ? [taskSettingsRequest<BoardStaleRules>(`boards/${props.board.id}/stale-automation`, 'PUT', {
            autoArchiveDays: archiveDays,
            autoCancelDays: cancelDays,
          })]
        : []),
    ]);
    toast.success(t('Настройки автоматизации сохранены'));
    emit('updated', updated);
    emit('update:open', false);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить автоматизацию'));
  } finally {
    saving.value = false;
  }
}

async function preview(): Promise<void> {
  if (!props.board || reconciling.value) return;
  reconciling.value = true; reconcileError.value = '';
  try { plan.value = await taskSettingsRequest(`boards/${props.board.id}/reconcile-statuses`); }
  catch (e) { reconcileError.value = e instanceof Error ? e.message : t('Не удалось проверить размещения'); }
  finally { reconciling.value = false; }
}
async function reconcile(): Promise<void> {
  if (!props.board || !plan.value || reconciling.value) return;
  reconciling.value = true; reconcileError.value = '';
  try {
    const result = await taskSettingsRequest<{ moved: number; batchId: string }>(`boards/${props.board.id}/reconcile-statuses`, 'POST', { hash: plan.value.hash });
    lastBatch.value = result.batchId; plan.value = null;
    toast.success(t('Приведено к статусам: {v0}', { v0: result.moved })); emit('updated', props.board);
  } catch (e) { reconcileError.value = e instanceof Error ? e.message : t('Не удалось согласовать размещения'); }
  finally { reconciling.value = false; }
}
async function rollback(): Promise<void> {
  if (!props.board || !lastBatch.value || reconciling.value) return;
  reconciling.value = true;
  try {
    const result = await taskSettingsRequest<{ rolledBack: number; skipped: number }>(`boards/${props.board.id}/reconcile-statuses/rollback`, 'POST', { batchId: lastBatch.value });
    toast.success(t('Возвращено: {v0}. С более поздними изменениями: {v1}', { v0: result.rolledBack, v1: result.skipped }));
    lastBatch.value = null; emit('updated', props.board);
  } catch (e) { reconcileError.value = e instanceof Error ? e.message : t('Не удалось отменить согласование'); }
  finally { reconciling.value = false; }
}
</script>

<template>
  <SettingsFrame
    :open="open" :inline="inline"
    :title="showProject && projectId ? t('Правила проекта') : t('Автоматизация доски')"
    :description="showProject && projectId
      ? (board?.projectName || t('Проект №{v0}', { v0: projectId }))
      : t('Правила, которые двигают, убирают в архив или отменяют карточки сами. Выключенное правило ничего не делает.')"
    content-class="max-h-[85vh] overflow-y-auto sm:max-w-md"
    @update:open="(v) => emit('update:open', v)"
  >
      <Button v-if="projectId" type="button" size="sm" variant="outline" data-test="ba-project" @click="showProject = !showProject">
        {{ showProject ? t('К настройкам доски') : t('Правила проекта и журнал') }}
      </Button>
      <ProjectRules v-if="open && showProject && projectId" :key="projectId" :project-id="projectId" />
      <div v-else class="space-y-3">
        <Button
          id="ba-move"
          type="button"
          variant="outline"
          size="default"
          role="switch"
          :aria-checked="moveOnStatus"
          class="flex h-auto w-full items-start justify-start gap-3 whitespace-normal rounded-md border-border bg-transparent px-3 py-2.5 text-left font-normal shadow-none hover:bg-muted motion-safe:active:translate-y-0"
          @click="moveOnStatus = !moveOnStatus"
        >
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-medium leading-snug"> {{ t('Переносить карточку в колонку статуса при смене статуса задачи') }} </span>
            <span class="mt-1 block text-xs leading-snug text-muted-foreground"> {{ t('Включено: задачу закрыли или сменили ей статус — карточка сама уедет в колонку с этим статусом, например из «В работе» в «Готово». Выключено: карточка остаётся там, где её положили, даже у закрытой задачи. Перенос карточки руками по-прежнему меняет статус задачи.') }} </span>
          </span>
          <span
            class="relative mt-0.5 h-4 w-7 shrink-0 rounded-full transition-colors"
            :class="moveOnStatus ? 'bg-primary' : 'bg-muted-foreground/25'"
            aria-hidden="true"
          >
            <span
              class="absolute top-0.5 size-3 rounded-full bg-white shadow transition-[left,transform] duration-150"
              :class="moveOnStatus ? 'left-3.5' : 'left-0.5'"
            ></span>
          </span>
        </Button>

        <!-- Авто-архив выполненных карточек (GitLab #159) -->
        <div class="rounded-md border px-3 py-2.5">
          <Button
            id="ba-auto-archive"
            type="button"
            variant="ghost"
            size="default"
            role="switch"
            :aria-checked="autoArchiveEnabled"
            :disabled="loadingRules || !staleRulesLoaded"
            class="flex h-auto w-full items-start justify-start gap-3 whitespace-normal border-0 p-0 text-left font-normal hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
            data-test="ba-auto-archive-toggle"
            @click="toggleAutoArchive"
          >
            <span class="min-w-0 flex-1">
              <span class="block text-sm font-medium leading-snug"> {{ t('Авто-архив выполненных через N дней') }} </span>
              <span class="mt-1 block text-xs leading-snug text-muted-foreground"> {{ t('Выполненные карточки без изменений дольше указанного срока убираются с доски. Сами задачи не удаляются и остаются доступны в списке и поиске.') }} </span>
            </span>
            <span
              class="relative mt-0.5 h-4 w-7 shrink-0 rounded-full transition-colors"
              :class="autoArchiveEnabled ? 'bg-primary' : 'bg-muted-foreground/25'"
              aria-hidden="true"
            >
              <span
                class="absolute top-0.5 size-3 rounded-full bg-white shadow transition-all"
                :class="autoArchiveEnabled ? 'left-3.5' : 'left-0.5'"
              ></span>
            </span>
          </Button>
          <div v-if="autoArchiveEnabled" class="mt-2.5 flex items-center gap-2 border-t pt-2.5 text-xs">
            <label for="ba-auto-archive-days" class="text-muted-foreground">{{ t('Убирать через') }}</label>
            <Input
              id="ba-auto-archive-days"
              v-model.number="autoArchiveDays"
              type="number"
              :min="MIN_DAYS"
              :max="MAX_DAYS"
              class="h-7 w-20 text-xs"
              data-test="ba-auto-archive-days"
            />
            <span class="text-muted-foreground">{{ t('дн. (1–365)') }}</span>
          </div>
        </div>

        <!-- Авто-отмена залежавшихся задач (GitLab #159) -->
        <div class="rounded-md border px-3 py-2.5">
          <Button
            id="ba-auto-cancel"
            type="button"
            variant="ghost"
            size="default"
            role="switch"
            :aria-checked="autoCancelEnabled"
            :disabled="loadingRules || !staleRulesLoaded"
            class="flex h-auto w-full items-start justify-start gap-3 whitespace-normal border-0 p-0 text-left font-normal hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
            data-test="ba-auto-cancel-toggle"
            @click="toggleAutoCancel"
          >
            <span class="min-w-0 flex-1">
              <span class="block text-sm font-medium leading-snug"> {{ t('Авто-отмена без движения через N дней') }} </span>
              <span class="mt-1 block text-xs leading-snug text-muted-foreground"> {{ t('Открытые задачи без обновлений дольше указанного срока автоматически переводятся в статус «Отменена» с системным комментарием.') }} </span>
            </span>
            <span
              class="relative mt-0.5 h-4 w-7 shrink-0 rounded-full transition-colors"
              :class="autoCancelEnabled ? 'bg-primary' : 'bg-muted-foreground/25'"
              aria-hidden="true"
            >
              <span
                class="absolute top-0.5 size-3 rounded-full bg-white shadow transition-all"
                :class="autoCancelEnabled ? 'left-3.5' : 'left-0.5'"
              ></span>
            </span>
          </Button>
          <div v-if="autoCancelEnabled" class="mt-2.5 flex items-center gap-2 border-t pt-2.5 text-xs">
            <label for="ba-auto-cancel-days" class="text-muted-foreground">{{ t('Отменять через') }}</label>
            <Input
              id="ba-auto-cancel-days"
              v-model.number="autoCancelDays"
              type="number"
              :min="MIN_DAYS"
              :max="MAX_DAYS"
              class="h-7 w-20 text-xs"
              data-test="ba-auto-cancel-days"
            />
            <span class="text-muted-foreground">{{ t('дн. (1–365)') }}</span>
          </div>
        </div>

        <div v-if="rulesError" role="alert" class="flex flex-wrap items-center gap-2 text-xs text-destructive" data-test="ba-rules-error">
          <span class="min-w-0 flex-1">{{ rulesError }}</span>
          <Button
            v-if="!staleRulesLoaded && board"
            type="button"
            size="xs"
            variant="outline"
            :disabled="loadingRules"
            data-test="ba-rules-retry"
            @click="loadStaleRules(board.id)"
          >{{ t('Повторить') }}</Button>
        </div>

        <div class="space-y-2 rounded-md border p-3">
          <h3 class="text-sm font-medium">{{ t('Разово привести колонки к статусам') }}</h3>
          <p class="text-xs text-muted-foreground">{{ t('Переносит существующие карточки в колонки их статусов. Недостающие колонки будут созданы. Статусы задач и переключатель автоматизации сохраняются.') }}</p>
          <Button type="button" size="sm" variant="outline" :disabled="reconciling || !board" @click="preview">{{ t('Проверить расхождения') }}</Button>
          <p v-if="reconcileError" role="alert" class="text-xs text-destructive">{{ reconcileError }}</p>
          <template v-if="plan">
            <p class="text-xs">{{ t('Карточек к переносу:') }} {{ plan.moves.length }}{{ t('. Новых колонок:') }} {{ plan.newColumns.length }}.</p>
            <p v-if="plan.readonly" class="text-xs text-muted-foreground">{{ t('Закрытый спринт доступен только для чтения.') }}</p>
            <ul class="max-h-32 space-y-1 overflow-auto text-xs"><li v-for="move in plan.moves.slice(0, 30)" :key="move.id">#{{ move.id }} {{ move.title }} → {{ move.targetName }}</li></ul>
            <Button v-if="plan.moves.length && !plan.readonly" type="button" variant="default" size="sm" :disabled="reconciling" @click="reconcile">{{ t('Перенести') }} {{ plan.moves.length }} {{ t('карточек') }}</Button>
          </template>
          <Button v-if="lastBatch" type="button" size="sm" variant="outline" :disabled="reconciling" @click="rollback">{{ t('Отменить последний перенос') }}</Button>
        </div>
      </div>

    <template v-if="!showProject || !projectId" #footer>
        <Button v-if="inline" type="button" variant="ghost" size="default" :disabled="saving" @click="reset">{{ t('Вернуть сохранённое') }}</Button>
        <Button v-else type="button" variant="ghost" size="default" @click="emit('update:open', false)">{{ t('Отмена') }}</Button>
        <Button type="button" variant="default" size="default" :disabled="saving || loadingRules || !board" data-test="ba-save" @click="save">{{ t('Сохранить') }}</Button>
    </template>
  </SettingsFrame>
</template>
