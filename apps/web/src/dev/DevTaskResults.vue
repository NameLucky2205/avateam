<script setup lang="ts">
// Блок «Результат» карточки задачи (GitLab #360).
// У задачи с кодом результат — влитый MR. У презентации, ролика, документа
// результат — ссылка или файл, приложенный к задаче. Хранится в data.results;
// сюда приходит как есть, показывается только то, что прошло нормализацию.
import { computed, ref } from 'vue';
import {
  normalizeTaskResults, normalizeTaskResultUrl, TASK_RESULTS_MAX, type TaskResult,
} from '@avateam/shared';
import { CheckCircle2, ExternalLink, Paperclip, Trash2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import DevSelect from './DevSelect.vue';
import { t } from '@/i18n';

const props = defineProps<{
  results: unknown;
  /** Файлы задачи: из них выбирают файл-результат. */
  files: readonly { id: number; filename: string }[];
  mayEdit: boolean;
  /** У проекта задачи нет кода: блок стоит на месте «Пути до прода». */
  insteadOfCode?: boolean;
}>();

const emit = defineEmits<{
  (e: 'set-results', value: TaskResult[]): void;
  (e: 'open-file', attachmentId: number): void;
}>();

const items = computed<TaskResult[]>(() => normalizeTaskResults(props.results));
const full = computed(() => items.value.length >= TASK_RESULTS_MAX);

const adding = ref(false);
const url = ref('');
const title = ref('');
const problem = ref('');

/** Файлы задачи, которые ещё не отмечены результатом. */
const freeFiles = computed(() => {
  const taken = new Set(items.value.flatMap((r) => (r.kind === 'file' ? [r.attachmentId] : [])));
  return props.files.filter((f) => !taken.has(f.id));
});

/** Файл результата могли удалить из задачи: имя берём из задачи, иначе сохранённое. */
function fileTitle(r: Extract<TaskResult, { kind: 'file' }>): string {
  return props.files.find((f) => f.id === r.attachmentId)?.filename ?? r.title;
}
function fileMissing(r: Extract<TaskResult, { kind: 'file' }>): boolean {
  return !props.files.some((f) => f.id === r.attachmentId);
}

function resetForm(): void {
  adding.value = false;
  url.value = '';
  title.value = '';
  problem.value = '';
}

function addLink(): void {
  const clean = normalizeTaskResultUrl(url.value);
  if (!clean) { problem.value = t('Нужна ссылка вида https://…'); return; }
  if (items.value.some((r) => r.kind === 'link' && r.url === clean)) { problem.value = t('Эта ссылка уже в результате'); return; }
  const next = normalizeTaskResults([...items.value, { kind: 'link', url: clean, title: title.value }]);
  emit('set-results', next);
  resetForm();
}

const freeFileOptions = computed<Array<{ value: number | null; label: string }>>(() =>
  freeFiles.value.map((f) => ({ value: f.id, label: f.filename })),
);

function addFile(id: number | null): void {
  if (id == null) return;
  const file = props.files.find((f) => f.id === id);
  if (!file) return;
  emit('set-results', normalizeTaskResults([...items.value, { kind: 'file', attachmentId: file.id, title: file.filename }]));
}

function remove(index: number): void {
  emit('set-results', items.value.filter((_, i) => i !== index));
}
</script>

<template>
  <section class="border-b border-border py-3 text-sm" data-block="results" :aria-label="t('Результат задачи')">
    <div class="flex items-center gap-2">
      <CheckCircle2 class="size-4 shrink-0 text-muted-foreground" />
      <span class="font-medium">{{ t('Результат') }}</span>
      <span v-if="items.length" class="text-xs text-muted-foreground" data-test="results-count">{{ items.length }}</span>
      <span v-else class="min-w-0 flex-1 truncate text-xs text-muted-foreground" data-test="results-empty">
        {{ insteadOfCode
          ? t('у проекта нет кода — результат задачи указывают ссылкой или файлом')
          : t('ссылка или файл, если результат задачи не код') }}
      </span>
      <span class="flex-1"></span>
      <Button
        v-if="mayEdit && !full && !adding"
        type="button"
        variant="ghost"
        size="xs"
        data-test="results-add"
        class="h-auto min-h-6 shrink-0 px-1.5 py-0 font-normal text-muted-foreground hover:text-foreground"
        @click="adding = true"
      >{{ t('+ Ссылка') }}</Button>
      <DevSelect
        v-if="mayEdit && !full && freeFiles.length"
        data-test="results-file-select"
        :aria-label="t('Отметить файл задачи результатом')"
        :placeholder="t('+ Файл задачи')"
        class="h-6 w-auto max-w-44 shrink-0 border-transparent bg-transparent px-1.5 text-xs text-muted-foreground shadow-none hover:border-control"
        :options="freeFileOptions"
        :model-value="null"
        @update:model-value="addFile"
      />
    </div>

    <ul v-if="items.length" class="mt-1.5 flex flex-col gap-0.5" data-test="results-list">
      <li v-for="(r, i) in items" :key="r.kind === 'link' ? r.url : `f${r.attachmentId}`" class="group flex min-w-0 items-center gap-2">
        <template v-if="r.kind === 'link'">
          <ExternalLink class="size-3.5 shrink-0 text-muted-foreground" />
          <a
            :href="r.url" target="_blank" rel="noopener noreferrer"
            data-test="result-link"
            class="min-w-0 truncate text-primary hover:underline"
            :title="r.url"
          >{{ r.title }}</a>
        </template>
        <template v-else>
          <Paperclip class="size-3.5 shrink-0 text-muted-foreground" />
          <span v-if="fileMissing(r)" data-test="result-file-missing" class="min-w-0 truncate text-muted-foreground line-through" :title="t('Файл удалён из задачи')">{{ fileTitle(r) }}</span>
          <Button
            v-else
            type="button"
            variant="link"
            size="xs"
            data-test="result-file"
            class="h-auto min-w-0 max-w-full justify-start p-0 text-left text-sm font-normal text-primary"
            :title="t('Скачать {v0}', { v0: fileTitle(r) })"
            @click="emit('open-file', r.attachmentId)"
          ><span class="truncate">{{ fileTitle(r) }}</span></Button>
        </template>
        <span class="flex-1"></span>
        <Button
          v-if="mayEdit"
          type="button"
          variant="ghost"
          size="icon-xs"
          data-test="result-remove"
          class="size-6 shrink-0 rounded text-muted-foreground opacity-60 hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] hover:opacity-100 [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :title="r.kind === 'link' ? t('Убрать ссылку из результата') : t('Убрать файл из результата (в задаче файл останется)')"
          :aria-label="t('Убрать из результата: {v0}', { v0: r.kind === 'link' ? r.title : fileTitle(r) })"
          @click="remove(i)"
        ><Trash2 class="size-3.5" /></Button>
      </li>
    </ul>

    <form v-if="adding" class="mt-2 flex flex-wrap items-center gap-1.5" data-test="results-form" @submit.prevent="addLink">
      <input
        v-model="url"
        type="text"
        maxlength="2000"
        data-test="results-url"
        :aria-label="t('Ссылка на результат')"
        :placeholder="t('https://… — презентация, ролик, макет, документ')"
        class="h-7 min-w-48 flex-1 rounded border border-border bg-background px-1.5 text-sm outline-none focus:border-primary"
        @input="problem = ''"
      />
      <input
        v-model="title"
        type="text"
        maxlength="200"
        data-test="results-title"
        :aria-label="t('Название результата')"
        :placeholder="t('Название (необязательно)')"
        class="h-7 w-44 rounded border border-border bg-background px-1.5 text-sm outline-none focus:border-primary"
      />
      <Button type="submit" variant="default" size="xs" data-test="results-save" class="rounded px-2">{{ t('Добавить') }}</Button>
      <Button type="button" variant="ghost" size="xs" class="px-1.5 font-normal text-muted-foreground hover:text-foreground" @click="resetForm">{{ t('Отмена') }}</Button>
      <p v-if="problem" class="w-full text-xs text-destructive" data-test="results-problem" role="alert">{{ problem }}</p>
    </form>
  </section>
</template>
