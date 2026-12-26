<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { FileText, Plus } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { kbApi, type ProjectDocumentInput } from '../api/kb';
import { hashUrl } from '../records/record-link';
import DevSelect from './DevSelect.vue';
import { t } from '@/i18n';

const props = defineProps<{ projectId: number; taskId?: number; canCreate: boolean }>();
const projectEditable = ref(false);
const mayCreate = computed(() => props.canCreate && (props.taskId == null || projectEditable.value));
const documents = ref<Array<{ id: number; title: string }>>([]);
const loading = ref(true);
const error = ref('');
const open = ref(false);
const saving = ref(false);
const titleInput = ref<HTMLInputElement>();
const title = ref('');
const template = ref<ProjectDocumentInput['template']>('spec');
const TEMPLATE_OPTIONS: ReadonlyArray<{ value: ProjectDocumentInput['template']; label: string }> = [
  { value: 'spec', label: t('Техническое задание') },
  { value: 'decision', label: t('Решение') },
  { value: 'retro', label: t('Ретроспектива') },
];

// Родитель монтирует отдельный экземпляр для каждой записи через :key.
async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const pages = await kbApi.recordWikiMentions(props.taskId ?? props.projectId);
    documents.value = pages
      .filter(p => p.space === 'wiki' && p.kind === 'page' && p.linkKind === 'manual')
      .map(p => ({ id: p.pageId, title: p.title }));
    // Исполнитель задачи может быть наблюдателем в её проекте.
    if (props.taskId != null && props.canCreate) {
      const access = await kbApi.projectDocumentAccess(props.projectId);
      projectEditable.value = access.canCreateDocument === true;
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить документы');
  } finally {
    loading.value = false;
  }
}
onMounted(load);

async function start(): Promise<void> {
  template.value = 'spec';
  title.value = '';
  open.value = true;
  await nextTick();
  titleInput.value?.focus();
}

function cancel(): void {
  if (saving.value) return;
  error.value = '';
  open.value = false;
}

async function create(): Promise<void> {
  if (saving.value || !open.value || !mayCreate.value || !title.value.trim()) return;
  saving.value = true;
  error.value = '';
  try {
    const page = await kbApi.createProjectDocument({
      projectId: props.projectId, taskId: props.taskId, template: template.value, title: title.value.trim(),
    });
    documents.value.unshift({ id: page.id, title: page.title });
    open.value = false;
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось создать документ');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <section class="space-y-2 border-b border-border px-3 py-3 text-xs" :aria-label="t('Документы проекта')">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="font-medium">{{ t('Документы') }}</h3>
      <Button
        v-if="mayCreate && !open && !loading && !error"
        type="button"
        variant="ghost"
        size="xs"
        data-test="document-open"
        class="h-auto gap-1 rounded px-2 py-1 text-xs font-normal text-primary hover:bg-muted [&_svg:not(.v5b-glass-icon)]:size-3.5"
        @click="start"
      >
        <Plus class="size-3.5" /> {{ t('Создать документ') }} </Button>
    </div>
    <div v-if="open" class="space-y-2 rounded-md border p-3">
      <div class="block">
        <span class="block">{{ t('Шаблон') }}</span>
        <DevSelect
          v-model="template" :options="TEMPLATE_OPTIONS" :disabled="saving"
          :aria-label="t('Шаблон документа')" data-test="document-template"
          class="mt-1 h-8 w-full border-control bg-background px-2 text-xs shadow-none"
        />
      </div>
      <label class="block">{{ t('Название') }} <input
          ref="titleInput" v-model="title" type="text" maxlength="200" required :disabled="saving"
          class="mt-1 h-8 w-full rounded-md border bg-background px-2" @keydown.enter.stop.prevent="create" @keydown.esc.stop.prevent="cancel"
        >
      </label>
      <p class="text-muted-foreground">
        {{ taskId ? t('Статья появится в задаче и проекте.') : t('Статья появится в проекте.') }} {{ t('Сначала её видите только вы и администраторы. Доступ для команды можно открыть в вики.') }} </p>
      <div class="flex gap-2">
        <Button
          type="button"
          variant="default"
          size="xs"
          data-test="document-save"
          class="h-auto rounded-md px-3 py-1.5 text-xs"
          :disabled="saving || !title.trim()"
          @click="create"
        >{{ saving ? t('Создаём…') : t('Создать') }}</Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-test="document-cancel"
          class="h-auto rounded-md px-2 py-1 text-xs font-normal hover:bg-muted"
          :disabled="saving"
          @click="cancel"
        >{{ t('Отмена') }}</Button>
      </div>
    </div>
    <p v-if="error" role="alert" class="text-destructive">
      {{ error }}
      <Button v-if="!open" type="button" variant="link" size="xs" class="ml-1 h-auto p-0 text-xs font-normal text-destructive underline" @click="load">{{ t('Повторить') }}</Button>
    </p>
    <p v-else-if="loading" class="text-muted-foreground">{{ t('Загружаем документы…') }}</p>
    <p v-else-if="!documents.length && !open" class="text-muted-foreground">{{ t('Нет доступных документов') }}</p>
    <ul v-if="documents.length" class="space-y-1">
      <li v-for="doc in documents" :key="doc.id">
        <a
          class="flex items-center gap-2 rounded py-1 text-primary hover:underline"
          :href="hashUrl(`view=dev&wiki=${doc.id}`)" target="_blank" rel="noopener noreferrer"
        >
          <FileText class="size-3.5 shrink-0" />
          <span class="break-words">{{ doc.title }}</span>
        </a>
      </li>
    </ul>
  </section>
</template>
