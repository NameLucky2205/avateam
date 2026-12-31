<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue';
import type { WorkflowCaseDetail } from '@avateam/shared';
import { api, type DocumentTemplate } from '../api';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FileText, Download, RefreshCw } from '@/components/icons';
import RecordFilesTab from '../records/RecordFilesTab.vue';
import { currentUser } from '../auth';
import { downloadAttachment, workflowApi } from './api';
import { dateLabel, errorText, fieldText } from './format';
import { t } from '@/i18n';

// Договоры по шаблонам .docx (формирование, редакции, сверка) — лениво: окно
// отличий и таблица полей не должны утяжелять первую загрузку окна сделки.
const DocumentsPanel = defineAsyncComponent(() => import('./templates/DocumentsPanel.vue'));

// Типовой договор (NDA, партнёрский) по ИНН — отдельное окно, тоже лениво: до нажатия его кода в окне сделки нет.
const ContractCreateDialog = defineAsyncComponent(() => import('../contracts/ContractCreateDialog.vue'));

const props = defineProps<{ detail: WorkflowCaseDetail; timeZone: string }>();
const emit = defineEmits<{ saved: [detail: WorkflowCaseDetail]; refresh: []; 'open-record': [id: number]; 'open-templates': [] }>();
const EMPTY_VALUE = '__none__';
const templates = ref<DocumentTemplate[]>([]);
const templateId = ref('');
const contactId = ref(props.detail.workflow.contactId == null ? '' : String(props.detail.workflow.contactId));
const busy = ref(false);
const loading = ref(true);
const error = ref('');
const success = ref('');
const typicalOpen = ref(false);
const typicalUsed = ref(false);
// Кнопку видит сотрудник в сделке; точное право на договоры проверяет сервер, и отказ объяснит само окно.
const canTypical = computed(() => props.detail.record.kind === 'deal' && currentUser.value != null && currentUser.value.isStaff !== false);
function openTypical(): void { typicalUsed.value = true; typicalOpen.value = true; }
async function loadTemplates(): Promise<void> {
  loading.value = true; error.value = '';
  // Шаблоны Word формирует панель выше (DocumentsPanel): по ним старый генератор
  // давал пустой документ «успешно» (аудит 16.10.2026). Сервер их уже не отдаёт.
  try { templates.value = (await api.documentTemplates(props.detail.record.kind)).filter(item => item.isActive && item.format !== 'docx'); }
  catch (caught) { error.value = errorText(caught); }
  finally { loading.value = false; }
}
onMounted(loadTemplates);
/*
 * Редакции договоров по шаблонам Word показывает панель выше; в этом списке они
 * дублировались (аудит 16.10.2026). Список собирает сервер (model.ts, caseDetail —
 * запрос документов записи без фильтра редакций), и правильная правка — там:
 * `AND edition IS NULL`. Пока её нет, отличаем на месте: редакция нового
 * генератора — Word без версии условий (старый Word-генератор её всегда пишет).
 */
const textDocuments = computed(() => props.detail.documents
  .filter(document => !(document.format === 'docx' && document.workflowRevision == null)));
async function generate(): Promise<void> {
  if (!templateId.value || busy.value) return;
  busy.value = true; error.value = ''; success.value = '';
  try {
    const updated = await workflowApi.generate(props.detail.record.id, Number(templateId.value), contactId.value ? Number(contactId.value) : null);
    emit('saved', updated); success.value = t('Word-файл сформирован и сохранён в документах.');
  } catch (caught) { error.value = errorText(caught); }
  finally { busy.value = false; }
}
async function download(id: number, filename: string): Promise<void> {
  error.value = '';
  try { await downloadAttachment(id, filename.endsWith('.docx') ? filename : `${filename}.docx`); }
  catch (caught) { error.value = errorText(caught); }
}
</script>

<template>
  <section class="dw-section">
    <DocumentsPanel
      :record-id="detail.record.id"
      :object-type-key="detail.record.kind"
      :contacts="detail.contacts.map((person) => ({ id: person.id, title: person.title }))"
      :can-edit="detail.capabilities.canGenerate"
    />
  </section>
  <section v-if="canTypical" class="dw-section min-w-0">
    <div class="dw-section-top flex-wrap items-start">
      <div class="min-w-0 flex-1"><h2>{{ t('Типовой договор') }}</h2><p class="dw-muted">{{ t('NDA или партнёрский: контрагент проверяется по ЕГРЮЛ, договор получает номер в реестре и связывается с этой сделкой') }}</p></div>
      <Button variant="outline" size="sm" class="h-auto max-w-full whitespace-normal py-1.5 text-left" @click="openTypical"><FileText class="size-4 shrink-0" /><span>{{ t('Типовой договор (NDA / партнёрский)') }}</span></Button>
    </div>
    <ContractCreateDialog v-if="typicalUsed" v-model:open="typicalOpen" :deal-id="detail.record.id"
      :counterparty-id="detail.party?.id ?? null" :counterparty-title="detail.party?.title ?? null" :counterparty-inn="fieldText(detail.party?.fields, 'inn') || null"
      @created="emit('refresh')"
      @open-record="id => emit('open-record', id)" />
  </section>
  <section v-if="templates.length || textDocuments.length" class="dw-section">
    <div class="dw-section-top"><div><h2>{{ t('Документы по текстовым шаблонам') }}</h2><p class="dw-muted">{{ t('Версии с реквизитами и условиями на момент формирования') }}</p></div></div>
    <form v-if="detail.capabilities.canGenerate && templates.length" class="dw-form" @submit.prevent="generate">
      <div class="flex flex-col gap-1 text-xs font-medium">
        <span>{{ t('Шаблон') }}</span>
        <Select
          :model-value="templateId || EMPTY_VALUE"
          :disabled="loading || busy"
          @update:model-value="(v) => { templateId = v === EMPTY_VALUE || v == null ? '' : String(v); }"
        >
          <SelectTrigger :aria-label="t('Шаблон')">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem :value="EMPTY_VALUE">{{ loading ? t('Загрузка шаблонов…') : t('Выберите шаблон') }}</SelectItem>
            <SelectItem v-for="item in templates" :key="item.id" :value="String(item.id)">{{ item.name }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div class="flex flex-col gap-1 text-xs font-medium">
        <span>{{ t('Контакт в документе') }}</span>
        <Select
          :model-value="contactId || EMPTY_VALUE"
          :disabled="busy"
          @update:model-value="(v) => { contactId = v === EMPTY_VALUE || v == null ? '' : String(v); }"
        >
          <SelectTrigger :aria-label="t('Контакт в документе')">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem :value="EMPTY_VALUE">{{ t('Не выбран') }}</SelectItem>
            <SelectItem v-for="person in detail.contacts" :key="person.id" :value="String(person.id)">{{ person.title }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div><Button type="submit" :disabled="busy || !templateId"><FileText class="size-4" />{{ busy ? t('Формируем Word…') : t('Сформировать Word') }}</Button></div>
    </form>
    <div v-if="error" class="dw-error" role="alert">{{ error }} <Button variant="ghost" size="sm" @click="loadTemplates"><RefreshCw class="size-3" />{{ t('Обновить шаблоны') }}</Button></div>
    <p v-if="success" class="dw-callout" role="status">{{ success }}</p>
    <div v-for="document in textDocuments" :key="document.id" class="dw-row">
      <FileText class="size-5 shrink-0 text-primary" />
      <div class="dw-row-main"><strong>{{ document.name }}</strong><p>{{ dateLabel(document.createdAt, timeZone) }} · {{ document.format.toUpperCase() }}</p><p v-if="document.workflowRevision != null">{{ t('Версия условий') }} {{ document.workflowRevision }} · {{ document.isCurrent ? t('Актуальная') : t('Условия изменились — сформируйте новую версию') }}</p></div>
      <Button v-if="document.attachmentId" variant="outline" size="sm" :aria-label="t('Скачать {v0}', { v0: document.name })" @click="download(document.attachmentId, document.name)"><Download class="size-4" /><span class="sr-only">{{ t('Скачать') }}</span></Button>
    </div>
    <p v-if="!textDocuments.length" class="dw-empty">{{ t('Документы ещё не сформированы.') }}</p>
  </section>
  <section class="dw-section">
    <div class="dw-callout"><strong>{{ t('Электронное подписание') }}</strong><p>{{ detail.capabilities.edoReason || t('Статус подписания появится после подтверждения оператора ЭДО.') }}</p></div>
  </section>
  <section v-if="detail.contracts.length" class="dw-section min-w-0"><h2>{{ t('Связанные договоры') }}</h2><div v-for="contract in detail.contracts" :key="contract.id" class="dw-row min-w-0"><Button variant="link" class="h-auto max-w-full whitespace-normal break-words px-0 text-left" @click="emit('open-record', contract.id)">{{ contract.title }}</Button></div></section>
  <section class="dw-section"><h2>{{ t('Прикреплённые файлы') }}</h2><RecordFilesTab :key="detail.record.id" :record-id="detail.record.id" /></section>
</template>
