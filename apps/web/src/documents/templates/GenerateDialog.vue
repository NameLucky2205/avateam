<script setup lang="ts">
// «Сформировать договор»: шаблон, контакт, дата (сегодня в поясе аккаунта —
// её считает сервер), номер «из карточки» или «будет присвоен», таблица
// «поле — значение — откуда». Кнопка активна, только когда все обязательные
// поля заполнены: формировать договор с дырами незачем.
import { computed, ref, watch } from 'vue';
import { TEMPLATES_SETTINGS } from '@avateam/shared';
import { Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { localToday } from '../home-model';
import { templatesApi, type DocxTemplate, type EditionPreview } from './templates-api';
import { contactIdOf, FIELD_STATE_TEXT, fillPlaces, sourceHref, type ContactChoice } from './view';
import { t as tr } from '@/i18n';

const props = defineProps<{
  open: boolean;
  recordId: number;
  objectTypeKey: string;
  contacts: Array<{ id: number; title: string }>;
  /** «Сформировать заново»: редакция, которую заменяем, и её шаблон. */
  supersedes?: { documentId: number; templateId: number | null } | null;
}>();
const emit = defineEmits<{ 'update:open': [value: boolean]; generated: [documentId: number] }>();

const templates = ref<DocxTemplate[]>([]);
const templateId = ref<number | null>(null);
const contactChoice = ref<ContactChoice>('terms');
const docDate = ref('');
const preview = ref<EditionPreview | null>(null);
const busy = ref(false);
const error = ref('');

const errorText = (e: unknown): string => (e instanceof Error ? e.message : tr('Не получилось. Повторите попытку.'));

async function loadTemplates(): Promise<void> {
  error.value = '';
  try {
    templates.value = (await templatesApi.list(props.objectTypeKey)).filter((t) => t.isActive && t.current);
    templateId.value = props.supersedes?.templateId ?? templates.value[0]?.id ?? null;
  } catch (e) { error.value = errorText(e); }
}

/*
 * Было: ответы предпросмотра применялись в порядке прихода. Открытие окна
 * запускало два запроса (сброс полей и явный refresh), смена шаблона — ещё
 * один, и поздний ответ на старый шаблон затирал свежий; «Сформировать»
 * брало шаблон из этого ответа, а не из списка (аудит 16.10.2026). Стало:
 * у каждого запроса номер, применяется только последний; формировать можно,
 * только когда предпросмотр — про выбранный шаблон.
 */
let previewNo = 0;
const loadingPreview = ref(false);

async function refresh(): Promise<void> {
  const mine = ++previewNo;
  if (!templateId.value) { preview.value = null; loadingPreview.value = false; return; }
  loadingPreview.value = true; error.value = '';
  try {
    const next = await templatesApi.preview(props.recordId, {
      templateId: templateId.value, contactId: contactIdOf(contactChoice.value), docDate: docDate.value || null,
      supersedesId: props.supersedes?.documentId ?? null,
    });
    if (mine !== previewNo) return;
    preview.value = next;
    if (!docDate.value) docDate.value = next.docDate;
  } catch (e) {
    if (mine !== previewNo) return;
    preview.value = null; error.value = errorText(e);
  } finally {
    if (mine === previewNo) loadingPreview.value = false;
  }
}

watch(() => props.open, async (open) => {
  if (!open) return;
  preview.value = null; docDate.value = localToday(); contactChoice.value = 'terms';
  await loadTemplates();
  await refresh();
}, { immediate: true });
watch([templateId, contactChoice, docDate], () => { if (props.open) void refresh(); });

const templateIdValue = computed<string | undefined>({
  get: () => (templateId.value != null ? String(templateId.value) : undefined),
  set: (v) => { templateId.value = v ? Number(v) : null; },
});
const contactChoiceValue = computed<string>({
  get: () => String(contactChoice.value),
  set: (v) => { contactChoice.value = v === 'terms' || v === 'none' ? v : Number(v); },
});

/** Предпросмотр — про выбранный сейчас шаблон и уже не обновляется. */
const previewCurrent = computed(() => !loadingPreview.value && preview.value?.templateId === templateId.value);
/*
 * Пустые поля — по местам, со ссылкой «Открыть» (GitLab #120): раньше окно
 * только перечисляло, чего нет, и подсказка про «Нашу сторону» вела в
 * настройки, где полей реквизитов нет (#122). Ссылка открывает новую вкладку —
 * окно с выбранным шаблоном остаётся, после правки хватает «Обновить».
 */
const places = computed(() => fillPlaces(preview.value?.fields ?? []));
const needsSettings = computed(() => places.value.some((p) => p.href?.includes('view=settings')));

const numberText = computed(() => {
  const n = preview.value?.number;
  if (!n?.value) return tr('без номера');
  return n.fromCard ? tr('{v0} — из карточки', { v0: n.value }) : tr('будет присвоен {v0}', { v0: n.value });
});

async function generate(): Promise<void> {
  const shown = preview.value;
  if (!shown?.canGenerate || busy.value || !previewCurrent.value || !templateId.value) return;
  busy.value = true; error.value = '';
  try {
    const result = await templatesApi.generate(props.recordId, {
      templateId: templateId.value, templateVersionId: shown.templateVersionId, contactId: contactIdOf(contactChoice.value),
      docDate: docDate.value || null, supersedesId: props.supersedes?.documentId ?? null,
    });
    emit('generated', result.documentId);
    emit('update:open', false);
  } catch (e) { error.value = errorText(e); await refresh(); } finally { busy.value = false; }
}
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle>{{ supersedes ? tr('Сформировать заново') : tr('Сформировать договор') }}</DialogTitle>
        <DialogDescription> {{ tr('Значения берутся из карточек. Новая редакция не заменяет файл прежней — обе остаются в документах.') }} </DialogDescription>
      </DialogHeader>
      <div class="grid min-w-0 gap-3 sm:grid-cols-3">
        <div class="grid min-w-0 gap-1 text-sm">
          <span>{{ tr('Шаблон') }}</span>
          <Select v-model="templateIdValue" :disabled="busy || loadingPreview || !templates.length">
            <SelectTrigger class="w-full min-w-0" :aria-label="tr('Шаблон')">
              <SelectValue class="truncate" :placeholder="tr('Выберите шаблон')" />
            </SelectTrigger>
            <SelectContent class="max-w-[min(28rem,calc(100vw-2rem))]">
              <SelectItem v-for="t in templates" :key="t.id" :value="String(t.id)" class="break-words">
                {{ t.name }}{{ t.contractKind ? ` · ${t.contractKind}` : '' }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div class="grid min-w-0 gap-1 text-sm">
          <span>{{ tr('Контактное лицо') }}</span>
          <Select v-model="contactChoiceValue" :disabled="busy || loadingPreview">
            <SelectTrigger class="w-full min-w-0" :aria-label="tr('Контактное лицо')">
              <SelectValue class="truncate" />
            </SelectTrigger>
            <SelectContent class="max-w-[min(24rem,calc(100vw-2rem))]">
              <SelectItem value="terms">{{ tr('Из условий сделки') }}</SelectItem>
              <SelectItem value="none">{{ tr('Без контакта') }}</SelectItem>
              <SelectItem v-for="c in contacts" :key="c.id" :value="String(c.id)" class="break-words">{{ c.title }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <label class="grid min-w-0 gap-1 text-sm">{{ tr('Дата договора') }} <input v-model="docDate" type="date" class="h-9 w-full min-w-0 rounded-lg border border-control bg-surface-card px-3 text-sm" :disabled="busy || loadingPreview">
        </label>
      </div>
      <p v-if="!templates.length && !error" class="text-sm text-muted-foreground"> {{ tr('Для этого типа записи нет действующих шаблонов Word. Загрузить шаблон может администратор: «') }}{{ TEMPLATES_SETTINGS }}».
      </p>
      <p v-if="preview" class="text-sm">{{ tr('Номер:') }} <strong>{{ numberText }}</strong> {{ tr('· редакция') }} {{ preview.edition }} {{ tr('· шаблон v') }}{{ preview.version }}</p>
      <div v-if="preview" class="max-h-80 overflow-auto rounded-md border">
        <table class="w-full text-sm">
          <thead class="sticky top-0 bg-table-header text-left">
            <tr><th class="p-2">{{ tr('Поле') }}</th><th class="p-2">{{ tr('Значение') }}</th><th class="p-2">{{ tr('Откуда') }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="f in preview.fields" :key="f.key" :class="f.state !== 'filled' && !f.optional ? 'bg-[var(--v5b-destructive-soft-bg)]' : ''">
              <td class="p-2">{{ f.label }}<span v-if="f.optional" class="text-muted-foreground"> {{ tr('(необязательное)') }}</span></td>
              <td class="p-2">{{ f.value ?? (FIELD_STATE_TEXT[f.state] ? tr(FIELD_STATE_TEXT[f.state]) : '') }}</td>
              <td class="p-2 text-muted-foreground">
                <a v-if="sourceHref(f.sourceLink)" :href="sourceHref(f.sourceLink)!" target="_blank" rel="noopener" class="text-primary hover:underline">{{ f.source }}</a>
                <template v-else>{{ f.source }}</template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="preview?.missing.length" class="grid gap-1 text-sm" role="alert">
        <p class="text-destructive">{{ tr('Чтобы сформировать договор, заполните:') }}</p>
        <ul class="grid gap-1 pl-4">
          <li v-for="place in places" :key="place.source" class="list-disc">
            <span class="text-destructive">{{ place.labels.join(', ') }}</span>
            <span class="text-muted-foreground"> — {{ place.source }}</span>
            <a v-if="place.href" :href="place.href" target="_blank" rel="noopener" class="ml-1 text-primary hover:underline">{{ tr('Открыть') }}</a>
          </li>
        </ul>
        <p class="text-xs text-muted-foreground"> {{ tr('Ссылки открываются в новой вкладке. Заполнив, нажмите «Обновить» — окно перечитает поля.') }} <template v-if="needsSettings"> {{ tr('Настройки шаблонов меняют владелец и администратор.') }}</template>
        </p>
      </div>
      <p v-for="w in preview?.warnings ?? []" :key="w" class="text-sm text-status-warning-fg" role="status">{{ w }}</p>
      <p v-if="preview?.hidden.length" class="text-sm text-destructive" role="alert"> {{ tr('Вам не видны поля:') }} {{ preview.hidden.join(', ') }}{{ tr('. Сформирует администратор.') }} </p>
      <p v-if="error" class="text-sm text-destructive" role="alert">{{ error }}</p>
      <DialogFooter>
        <Button variant="ghost" :disabled="busy" @click="emit('update:open', false)">{{ tr('Отмена') }}</Button>
        <Button variant="outline" :disabled="busy || loadingPreview || !templateId" @click="refresh">{{ tr('Обновить') }}</Button>
        <Button :disabled="busy || !preview?.canGenerate || !previewCurrent" @click="generate">
          <Loader2 v-if="busy || loadingPreview" class="size-4 animate-spin" />{{ tr('Сформировать') }} </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
