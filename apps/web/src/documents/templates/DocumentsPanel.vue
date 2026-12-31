<script setup lang="ts">
// Документы записи по шаблонам: одна панель и для окна сделки, и для вкладки
// «Документы» полной карточки. Подключается через defineAsyncComponent —
// окно отличий и таблица полей не должны раздувать первую загрузку.
import { computed, onMounted, ref } from 'vue';
import { toast } from '@/components/ui/sonner';
import { Download, FileText, RefreshCw, Upload } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { downloadAttachment } from '../api';
import DiffDialog from './DiffDialog.vue';
import GenerateDialog from './GenerateDialog.vue';
import { templatesApi, type Comparison, type DocumentLine } from './templates-api';
import { editionTitle, lineChips, type Tone } from './view';
import { t as tr } from '@/i18n';

const props = defineProps<{
  recordId: number;
  objectTypeKey: string;
  contacts: Array<{ id: number; title: string }>;
  /**
   * Верхняя граница от родителя (например, «сотрудник»). Решает сервер: право
   * правки типа записи и не наблюдатель — кнопки показываем, только если
   * согласны оба. Было: показывались по одному признаку «сотрудник», и
   * наблюдатель видел кнопку, на которую сервер отвечал отказом (аудит 16.10.2026).
   */
  canEdit: boolean;
  /**
   * Карточка записи: без действующих шаблонов Word для типа и без уже
   * сформированных договоров панель не показывается (жучок №161 — «Сформировать
   * договор» стоял у задачи, где договору не место, и вёл в пустые настройки).
   */
  hideWhenUnused?: boolean;
}>();
const emit = defineEmits<{ availability: [available: boolean] }>();
const serverCanEdit = ref(false);
const editAllowed = computed(() => props.canEdit && serverCanEdit.value);

const lines = ref<DocumentLine[]>([]);
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const generateOpen = ref(false);
const supersedes = ref<{ documentId: number; templateId: number | null } | null>(null);
const expanded = ref<number | null>(null);
const diffOpen = ref(false);
const comparison = ref<Comparison | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);

const TONES: Record<Tone, string> = {
  ok: 'bg-status-success-bg', warn: 'bg-status-warning-bg', bad: 'bg-status-danger-bg', muted: 'bg-muted',
};
const errorText = (e: unknown): string => (e instanceof Error ? e.message : tr('Не получилось. Повторите попытку.'));

/** Есть ли для типа записи действующий шаблон Word; null — ещё не знаем. */
const hasTemplates = ref<boolean | null>(null);
const available = computed(() => !props.hideWhenUnused || lines.value.length > 0 || hasTemplates.value === true || Boolean(error.value));

async function load(): Promise<void> {
  loading.value = true; error.value = '';
  try { lines.value = await templatesApi.lines(props.recordId); } catch (e) { error.value = errorText(e); } finally { loading.value = false; }
}
async function loadTemplates(): Promise<void> {
  if (!props.hideWhenUnused) return;
  try {
    hasTemplates.value = (await templatesApi.list(props.objectTypeKey)).some((t) => t.isActive && t.current);
  } catch {
    // Не узнали — показываем панель: спрятать нужное хуже, чем показать лишнее.
    hasTemplates.value = true;
  }
}
async function loadAccess(): Promise<void> {
  if (!props.canEdit) return;
  try { serverCanEdit.value = (await templatesApi.access(props.recordId)).canEdit; } catch { serverCanEdit.value = false; }
}
onMounted(async () => {
  void loadAccess();
  await Promise.all([load(), loadTemplates()]);
  emit('availability', available.value);
});

function openGenerate(line?: DocumentLine): void {
  const latest = line?.editions[line.editions.length - 1];
  supersedes.value = line && latest ? { documentId: latest.id, templateId: line.templateId } : null;
  generateOpen.value = true;
}

async function download(attachmentId: number | null, name: string): Promise<void> {
  if (!attachmentId) return;
  try { await downloadAttachment(attachmentId, name); } catch (e) { error.value = errorText(e); }
}

async function showComparison(id: number): Promise<void> {
  try { comparison.value = await templatesApi.comparison(props.recordId, id); diffOpen.value = true; } catch (e) { error.value = errorText(e); }
}

/** «Загрузить экземпляр клиента»: вложение записи, затем сверка. */
async function uploadClientCopy(event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  busy.value = true; error.value = '';
  try {
    const attachment = await templatesApi.uploadAttachment(props.recordId, file);
    comparison.value = await templatesApi.compare(props.recordId, attachment.id);
    diffOpen.value = true;
    await load();
    // Файл сохранён в любом случае; экземпляром договора — только если сверился.
    if (comparison.value.verdict === 'unrelated' || comparison.value.verdict === 'impossible') {
      toast.info(tr('Файл «{v0}» сохранён во вкладке «Файлы»', { v0: file.name }), { description: tr('Экземпляром договора он не стал: сверять не с чем.') });
    } else {
      toast.success(tr('Экземпляр клиента «{v0}» сохранён и сверен с договором', { v0: file.name }));
    }
  } catch (e) { error.value = errorText(e); } finally {
    busy.value = false;
    if (fileInput.value) fileInput.value.value = '';
  }
}
</script>

<template>
  <section v-if="available" class="min-w-0 space-y-3">
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      <h2 class="mr-auto min-w-0 text-base font-semibold">{{ tr('Договоры по шаблонам') }}</h2>
      <Button v-if="editAllowed" size="sm" class="h-auto max-w-full whitespace-normal py-1.5 text-left" :disabled="busy" @click="openGenerate()"><FileText class="size-4 shrink-0" /><span>{{ tr('Сформировать договор') }}</span></Button>
      <Button v-if="editAllowed" size="sm" variant="outline" class="h-auto max-w-full whitespace-normal py-1.5 text-left" :disabled="busy" @click="fileInput?.click()">
        <Upload class="size-4 shrink-0" /><span>{{ tr('Загрузить экземпляр клиента') }}</span>
      </Button>
      <input ref="fileInput" type="file" class="hidden" accept=".docx,.pdf" :aria-label="tr('Экземпляр договора от клиента')" @change="uploadClientCopy">
    </div>
    <p v-if="loading" class="text-sm text-muted-foreground">{{ tr('Загружаем документы…') }}</p>
    <p v-else-if="!lines.length && !error" class="text-sm text-muted-foreground"> {{ tr('Договоров из шаблонов пока нет.') }} {{ editAllowed ? tr('Сформируйте первый — номер и дата проставятся сами.') : '' }}
    </p>
    <p v-if="error" class="text-sm text-destructive" role="alert">
      {{ error }} <Button variant="ghost" size="sm" @click="load"><RefreshCw class="size-3" />{{ tr('Обновить') }}</Button>
    </p>
    <article v-for="line in lines" :key="line.rootId" class="min-w-0 rounded-md border p-3">
      <div class="flex min-w-0 flex-wrap items-start gap-2">
        <FileText class="mt-0.5 size-5 shrink-0 text-primary" />
        <div class="mr-auto min-w-0 flex-1">
          <p class="break-words font-medium">{{ editionTitle(line.editions[line.editions.length - 1]!, line.templateName) }}</p>
          <p class="mt-1 flex min-w-0 flex-wrap gap-1">
            <template v-for="chip in lineChips(line)" :key="chip.text">
              <Button v-if="chip.text.startsWith('сверка') && line.lastComparison" type="button" variant="ghost" size="xs"
                class="h-auto max-w-full whitespace-normal break-words rounded px-1.5 py-0.5 text-left text-xs font-normal underline-offset-2 hover:underline" :class="TONES[chip.tone]"
                @click="showComparison(line.lastComparison.id)">{{ chip.text }}</Button>
              <span v-else class="max-w-full break-words rounded px-1.5 py-0.5 text-xs" :class="TONES[chip.tone]">{{ chip.text }}</span>
            </template>
          </p>
        </div>
        <div class="flex max-w-full flex-wrap items-center gap-1">
          <Button size="sm" variant="ghost" @click="download(line.editions[line.editions.length - 1]!.attachmentId, line.editions[line.editions.length - 1]!.name)">
            <Download class="size-4" />{{ tr('Скачать') }} </Button>
          <Button v-if="editAllowed" size="sm" variant="ghost" @click="openGenerate(line)">{{ tr('Сформировать заново') }}</Button>
          <Button v-if="line.editions.length > 1" size="sm" variant="ghost" :aria-expanded="expanded === line.rootId"
            @click="expanded = expanded === line.rootId ? null : line.rootId">{{ tr('Редакции (') }}{{ line.editions.length }})</Button>
        </div>
      </div>
      <ul v-if="expanded === line.rootId" class="mt-2 space-y-1 border-t pt-2 text-sm">
        <li v-for="e in [...line.editions].reverse()" :key="e.id" class="flex flex-wrap items-center gap-2">
          <span class="mr-auto min-w-0 break-words">{{ editionTitle(e, line.templateName) }}</span>
          <Button size="sm" variant="ghost" @click="download(e.attachmentId, e.name)"><Download class="size-4" />{{ tr('Скачать') }}</Button>
        </li>
      </ul>
    </article>
    <GenerateDialog v-model:open="generateOpen" :record-id="recordId" :object-type-key="objectTypeKey" :contacts="contacts"
      :supersedes="supersedes" @generated="load" />
    <DiffDialog v-model:open="diffOpen" :comparison="comparison" />
  </section>
</template>
