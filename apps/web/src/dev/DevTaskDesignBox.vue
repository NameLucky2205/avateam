<script setup lang="ts">
// Блок «Дизайн и макет Figma» внутри карточки задачи (GitLab #430):
// связь «ждёт макет», ссылка Figma, отметка согласования и мягкое предупреждение.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { api, type SearchHit, type TaskDesignSpec, type UpdateTaskDesignPayload } from '../api';
import { createLatestGuard } from '../lib/latest';
import {
  AlertTriangle, Check, ExternalLink, Link2, Lock, Palette, Pencil, Trash2, X,
} from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import DevTag from './DevTag.vue';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  recordId: number;
  mayEdit?: boolean;
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'loaded', spec: TaskDesignSpec | null): void;
}>();

const spec = ref<TaskDesignSpec | null>(null);
const loading = ref(false);
const saving = ref(false);
const editing = ref(false);

const figmaDraft = ref('');
const figmaError = ref('');
const designTaskDraftId = ref<number | null>(null);
const designTaskDraftLabel = ref('');
const taskQuery = ref('');
const taskResults = ref<SearchHit[]>([]);
const taskSearchGuard = createLatestGuard();
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let loadSeq = 0;

const FIGMA_RE = /^https:\/\/(www\.)?figma\.com\/.+/i;

const canEditDesign = computed(() => props.mayEdit !== false && spec.value?.canEdit !== false);
const canApproveDesign = computed(() => props.mayEdit !== false && spec.value?.canApprove !== false);
const hasDesignData = computed(() => Boolean(spec.value?.figmaUrl || spec.value?.designTask));
const hasHiddenDesignTask = computed(() => Boolean(spec.value?.designTask?.hidden));

function resetTaskSearch(): void {
  if (searchTimer != null) { clearTimeout(searchTimer); searchTimer = null; }
  taskSearchGuard.invalidate();
  taskResults.value = [];
}

function formatApprovedDate(iso: string | null): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString(intlLocale(), {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

function validateFigmaDraft(raw: string): string {
  const v = raw.trim();
  if (!v) return '';
  if (!FIGMA_RE.test(v)) {
    return t('Укажите ссылку вида https://figma.com/… или https://www.figma.com/…');
  }
  return '';
}

async function load(): Promise<void> {
  if (!api.devDesign?.get) {
    spec.value = null;
    emit('loaded', null);
    return;
  }
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const res = await api.devDesign.get(props.recordId);
    if (seq !== loadSeq) return;
    spec.value = res;
    emit('loaded', res);
  } catch {
    if (seq === loadSeq) {
      spec.value = null;
      emit('loaded', null);
    }
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

watch(() => props.recordId, () => {
  editing.value = false;
  figmaError.value = '';
  taskQuery.value = '';
  resetTaskSearch();
  void load();
}, { immediate: true });

onBeforeUnmount(() => {
  resetTaskSearch();
  loadSeq += 1;
});

function startEdit(): void {
  figmaDraft.value = spec.value?.figmaUrl ?? '';
  figmaError.value = '';
  designTaskDraftId.value = spec.value?.designTaskId ?? null;
  designTaskDraftLabel.value = spec.value?.designTask && !spec.value.designTask.hidden
    ? `${spec.value.designTask.key} ${spec.value.designTask.title}`
    : '';
  taskQuery.value = '';
  resetTaskSearch();
  editing.value = true;
}

function cancelEdit(): void {
  editing.value = false;
  figmaError.value = '';
  taskQuery.value = '';
  resetTaskSearch();
}

function onTaskSearchInput(): void {
  if (searchTimer != null) { clearTimeout(searchTimer); searchTimer = null; }
  const ticket = taskSearchGuard.begin();
  const targetId = props.recordId;
  const q = taskQuery.value.trim();
  if (q.length < 2 || !api.search) {
    taskResults.value = [];
    return;
  }
  searchTimer = setTimeout(async () => {
    searchTimer = null;
    if (!taskSearchGuard.isCurrent(ticket) || targetId !== props.recordId) return;
    try {
      const hits = await api.search(q);
      if (!taskSearchGuard.isCurrent(ticket) || targetId !== props.recordId) return;
      taskResults.value = hits.filter((h) => h.id !== targetId).slice(0, 6);
    } catch {
      if (!taskSearchGuard.isCurrent(ticket) || targetId !== props.recordId) return;
      taskResults.value = [];
    }
  }, 200);
}

function pickDesignTask(hit: SearchHit): void {
  designTaskDraftId.value = hit.id;
  designTaskDraftLabel.value = `#${hit.id} ${hit.title}`;
  taskQuery.value = '';
  resetTaskSearch();
}

function clearDesignTaskDraft(): void {
  designTaskDraftId.value = null;
  designTaskDraftLabel.value = '';
  resetTaskSearch();
}

async function saveDesign(): Promise<void> {
  if (!api.devDesign?.update || saving.value) return;
  const err = validateFigmaDraft(figmaDraft.value);
  figmaError.value = err;
  if (err) return;

  resetTaskSearch();
  const targetId = props.recordId;
  const payload: UpdateTaskDesignPayload = {
    figmaUrl: figmaDraft.value.trim() || null,
  };
  // Скрытую задачу дизайна клиент не видит (designTaskId замаскирован null):
  // не отправляем designTaskId в PATCH, чтобы сохранение Figma не стирало связь (#746).
  if (!hasHiddenDesignTask.value) {
    payload.designTaskId = designTaskDraftId.value;
  }

  saving.value = true;
  try {
    const res = await api.devDesign.update(targetId, payload);
    if (targetId !== props.recordId) return;
    spec.value = res;
    emit('loaded', res);
    editing.value = false;
    toast.success(t('Данные о макете сохранены'));
  } catch (e) {
    if (targetId === props.recordId) {
      toast.error(e instanceof Error ? e.message : t('Не удалось сохранить данные о макете'));
    }
  } finally {
    saving.value = false;
  }
}

async function approve(): Promise<void> {
  if (!api.devDesign?.approve || saving.value) return;
  const targetId = props.recordId;
  saving.value = true;
  try {
    const res = await api.devDesign.approve(targetId);
    if (targetId !== props.recordId) return;
    spec.value = res;
    emit('loaded', res);
    toast.success(t('Макет согласован'));
  } catch (e) {
    if (targetId === props.recordId) {
      toast.error(e instanceof Error ? e.message : t('Не удалось согласовать макет'));
    }
  } finally {
    saving.value = false;
  }
}

async function clearApproval(): Promise<void> {
  if (!api.devDesign?.clearApproval || saving.value) return;
  const targetId = props.recordId;
  const ok = await confirmAction(t('Снять согласование макета?'), {
    effect: t('Отметка о согласовании дизайна будет снята, статус вернётся к «Макет не согласован».'),
    scope: t('Только эта задача. Ссылка на Figma и привязанная задача дизайна сохранятся.'),
    undo: t('Макет можно согласовать повторно в любой момент.'),
  }, { confirmLabel: t('Снять согласование'), destructive: true });
  if (!ok || targetId !== props.recordId) return;
  saving.value = true;
  try {
    const res = await api.devDesign.clearApproval(targetId);
    if (targetId !== props.recordId) return;
    spec.value = res;
    emit('loaded', res);
    toast.success(t('Согласование снято'));
  } catch (e) {
    if (targetId === props.recordId) {
      toast.error(e instanceof Error ? e.message : t('Не удалось снять согласование'));
    }
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <section
    v-if="spec || loading"
    class="border-b border-border py-3 text-sm"
    :aria-label="t('Дизайн и макет Figma')"
    data-test="task-design-box"
  >
    <div class="flex flex-wrap items-center gap-2">
      <Palette class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span class="font-medium">{{ t('Дизайн и макет') }}</span>
      <DevTag v-if="spec?.approvedAt" small tone="success" data-test="design-approved-badge"> {{ t('Согласовал') }} {{ spec.approvedByName || t('сотрудник') }} · {{ formatApprovedDate(spec.approvedAt) }}
      </DevTag>
      <DevTag v-else-if="hasDesignData" small tone="warning" data-test="design-pending-badge"> {{ t('Макет не согласован') }} </DevTag>
      <span class="flex-1"></span>
      <Button
        v-if="canEditDesign && !editing"
        type="button"
        size="sm"
        variant="ghost"
        class="h-7 px-2 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
        data-test="design-edit-btn"
        @click="startEdit"
      >
        <Pencil class="size-3.5" aria-hidden="true" />
        {{ hasDesignData ? t('Изменить') : t('Привязать макет') }}
      </Button>
    </div>

    <!-- Мягкое предупреждение: никогда не блокирует работу или переходы -->
    <div
      v-if="spec?.warning && !editing"
      role="status"
      data-test="design-readiness-warning"
      class="mt-2 flex items-start gap-2 rounded-md border border-status-warning-border bg-status-warning-bg px-2.5 py-2 text-xs text-status-warning-fg"
    >
      <AlertTriangle class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span class="min-w-0 flex-1">{{ spec.warning.message }}</span>
    </div>

    <!-- Просмотр -->
    <div v-if="!editing && hasDesignData" class="mt-2 space-y-2 text-xs">
      <div v-if="spec?.designTask" class="flex flex-wrap items-center gap-2" data-test="design-task-row">
        <span class="text-muted-foreground">{{ t('Ждёт макет:') }}</span>
        <span
          v-if="spec.designTask.hidden"
          class="inline-flex min-h-6 items-center gap-1 rounded border border-border bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground"
          data-test="design-task-hidden"
        >
          <Lock class="size-3" aria-hidden="true" />
          {{ spec.designTask.title }}
        </span>
        <Button
          v-else
          type="button"
          variant="outline"
          size="xs"
          class="h-auto min-h-6 max-w-full justify-start gap-1.5 rounded bg-muted/40 px-2 py-0.5 text-left text-xs shadow-none hover:border-primary hover:bg-muted/40 hover:text-primary motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
          data-test="design-task-link"
          @click="emit('open-record', spec.designTask.id)"
        >
          <Link2 class="size-3 shrink-0" aria-hidden="true" />
          <span class="shrink-0 tabular-nums">{{ spec.designTask.key }}</span>
          <span class="truncate">{{ spec.designTask.title }}</span>
        </Button>
        <DevTag
          v-if="spec.designTask.statusName && !spec.designTask.hidden"
          small
          :tone="spec.designTask.closed ? 'success' : 'neutral'"
        >
          {{ spec.designTask.statusName }}
        </DevTag>
      </div>

      <div v-if="spec?.figmaUrl" class="flex flex-wrap items-center gap-2" data-test="design-figma-row">
        <span class="text-muted-foreground">Figma:</span>
        <a
          :href="spec.figmaUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex min-h-6 max-w-full items-center gap-1 truncate font-medium text-primary underline-offset-2 hover:underline focus-visible:focus-ring"
          data-test="design-figma-link"
        >
          <ExternalLink class="size-3.5 shrink-0" aria-hidden="true" />
          <span class="truncate">{{ spec.figmaUrl }}</span>
        </a>
      </div>

      <div v-if="canApproveDesign" class="flex flex-wrap items-center gap-2 pt-0.5">
        <Button
          v-if="!spec?.approvedAt"
          type="button"
          size="sm"
          variant="outline"
          class="h-7 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :disabled="saving"
          data-test="design-approve-btn"
          @click="approve"
        >
          <Check class="size-3.5" aria-hidden="true" /> {{ t('Согласовать макет') }} </Button>
        <Button
          v-else
          type="button"
          size="sm"
          variant="ghost"
          class="h-7 text-xs text-muted-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :disabled="saving"
          data-test="design-unapprove-btn"
          @click="clearApproval"
        >
          <X class="size-3.5" aria-hidden="true" /> {{ t('Снять согласование') }} </Button>
      </div>
    </div>

    <p v-else-if="!editing && !loading" class="mt-1 text-xs text-muted-foreground"> {{ t('Ссылка на кадр Figma и задача дизайна не привязаны.') }} </p>

    <!-- Редактирование -->
    <form v-if="editing" class="mt-2.5 space-y-2.5 rounded-md border border-border bg-muted/20 p-2.5 text-xs" @submit.prevent="saveDesign">
      <div class="space-y-1">
        <label class="block font-medium text-foreground" :for="`figma-url-${recordId}`"> {{ t('Ссылка на кадр Figma') }} </label>
        <Input
          :id="`figma-url-${recordId}`"
          v-model="figmaDraft"
          type="url"
          placeholder="https://www.figma.com/design/…"
          class="h-8 text-xs"
          data-test="design-figma-input"
          @input="figmaError = validateFigmaDraft(figmaDraft)"
        />
        <p v-if="figmaError" role="alert" class="text-xs text-destructive">{{ figmaError }}</p>
      </div>

      <div class="space-y-1">
        <label class="block font-medium text-foreground" :for="`design-task-${recordId}`"> {{ t('Задача дизайна («ждёт макет»)') }} </label>
        <div
          v-if="hasHiddenDesignTask && spec?.designTask"
          class="flex items-center gap-2 rounded-md border border-border bg-muted/50 px-2 py-1 text-muted-foreground"
          data-test="design-task-hidden-edit"
        >
          <Lock class="size-3.5 shrink-0" aria-hidden="true" />
          <span class="min-w-0 flex-1 truncate">{{ spec.designTask.title }}</span>
        </div>
        <div v-else-if="designTaskDraftId" class="flex items-center gap-2 rounded-md border border-control bg-background px-2 py-1">
          <span class="min-w-0 flex-1 truncate font-medium">{{ designTaskDraftLabel || `#${designTaskDraftId}` }}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="size-6 shrink-0 rounded text-muted-foreground hover:bg-muted hover:text-destructive [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :aria-label="t('Отвязать задачу дизайна')"
            @click="clearDesignTaskDraft"
          >
            <Trash2 class="size-3.5" aria-hidden="true" />
          </Button>
        </div>
        <div v-else>
          <Input
            :id="`design-task-${recordId}`"
            v-model="taskQuery"
            type="text"
            :placeholder="t('Найти задачу дизайна по названию или номеру…')"
            class="h-8 text-xs"
            data-test="design-task-search"
            @input="onTaskSearchInput"
          />
          <ul v-if="taskResults.length" class="mt-1 max-h-36 overflow-y-auto rounded-md border border-border bg-popover p-1 shadow-sm">
            <li v-for="hit in taskResults" :key="hit.id">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="h-auto min-h-7 w-full justify-start gap-2 rounded px-2 py-1 text-left font-normal hover:bg-muted motion-safe:active:translate-y-0 focus-visible:focus-ring-inset"
                @click="pickDesignTask(hit)"
              >
                <span class="shrink-0 tabular-nums text-muted-foreground">#{{ hit.id }}</span>
                <span class="min-w-0 flex-1 truncate">{{ hit.title }}</span>
              </Button>
            </li>
          </ul>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2 pt-1">
        <Button type="submit" variant="default" size="sm" class="h-7 text-xs" :disabled="saving || Boolean(figmaError)" data-test="design-save-btn"> {{ t('Сохранить') }} </Button>
        <Button type="button" size="sm" variant="ghost" class="h-7 text-xs" :disabled="saving" @click="cancelEdit"> {{ t('Отмена') }} </Button>
      </div>
    </form>
  </section>
</template>
