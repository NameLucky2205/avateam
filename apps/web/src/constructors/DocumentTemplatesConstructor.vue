<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
// Конструктор шаблонов документов (account-level): список + диалог создания/правки.
// Бэкенд: api.documentTemplates / createDocTemplate / updateDocTemplate / deleteDocTemplate.
// Все обновления состояния иммутабельны (новые массивы/объекты).
import { computed, onMounted, reactive, ref } from 'vue';
import {
  api,
  type DocumentTemplate,
  type DocumentFormat,
  type ObjectTypeLite,
} from '../api';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import { FileText, Plus, Pencil, Trash2 } from '@/components/icons';
import { EMPTY_PLACEHOLDER_HINT, FORMAT_LABELS, FORMAT_OPTIONS, PLACEHOLDERS, WORKFLOW_PLACEHOLDERS } from '../records/document-utils';
import { t as tr } from '@/i18n';

// Спец-значение Select для «любого типа» (objectTypeKey=null). Пустая строка в
// reka-ui Select недопустима как value, поэтому используем явный токен.
const ANY_TYPE = '__any__';

// Литералы с двойными фигурными скобками — в константах, чтобы не ломать парсер
// шаблонов Vue (он принимает `{{ ... }}` за интерполяцию).
const DATA_PLACEHOLDER = tr('{{data.<ключ>}}');
const DATA_PLACEHOLDER_EXAMPLE = '{{data.amount}}';

// --- состояние ---
const templates = ref<DocumentTemplate[]>([]);
const objectTypes = ref<ObjectTypeLite[]>([]);
const loading = ref(false);
const error = ref('');

function message(e: unknown): string {
  return e instanceof Error ? e.message : tr('Непредвиденная ошибка');
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const [list, types] = await Promise.all([
      api.documentTemplates(),
      api.objectTypes(),
    ]);
    templates.value = list;
    objectTypes.value = types;
  } catch (e) {
    error.value = message(e);
  } finally {
    loading.value = false;
  }
}
onMounted(load);

/** Имя типа объекта по ключу (для колонки списка). null → «Любой тип». */
function typeLabel(key: string | null): string {
  if (key == null) return tr('Любой тип');
  return objectTypes.value.find((t) => t.key === key)?.name ?? key;
}

/** Заменить шаблон в списке новой версией (иммутабельно). */
function replaceTemplate(updated: DocumentTemplate): void {
  templates.value = templates.value.map((t) => (t.id === updated.id ? updated : t));
}

// --- диалог создания/редактирования ---
interface EditForm {
  id: number | null; // null = создание
  name: string;
  objectTypeKey: string; // ANY_TYPE | ключ типа
  format: DocumentFormat;
  body: string;
}
function emptyForm(): EditForm {
  return { id: null, name: '', objectTypeKey: ANY_TYPE, format: 'markdown', body: '' };
}
const showDialog = ref(false);
const form = reactive<EditForm>(emptyForm());
const saving = ref(false);
const bodyRef = ref<InstanceType<typeof Textarea> | null>(null);

const isEdit = computed(() => form.id != null);

function openCreate(): void {
  Object.assign(form, emptyForm());
  showDialog.value = true;
}
function openEdit(t: DocumentTemplate): void {
  Object.assign(form, {
    id: t.id,
    name: t.name,
    objectTypeKey: t.objectTypeKey ?? ANY_TYPE,
    format: t.format,
    body: t.body,
  });
  showDialog.value = true;
}
function closeDialog(): void {
  showDialog.value = false;
}

const canSave = computed(() => form.name.trim().length > 0);

/** Тело запроса из формы (ANY_TYPE → null). */
function formBody(): { name: string; objectTypeKey: string | null; format: DocumentFormat; body: string } {
  return {
    name: form.name.trim(),
    objectTypeKey: form.objectTypeKey === ANY_TYPE ? null : form.objectTypeKey,
    format: form.format,
    body: form.body,
  };
}

async function submit(): Promise<void> {
  if (!canSave.value || saving.value) return;
  saving.value = true;
  try {
    if (form.id == null) {
      const created = await api.createDocTemplate(formBody());
      templates.value = [created, ...templates.value];
      toast.success(tr('Шаблон создан'));
    } else {
      const updated = await api.updateDocTemplate(form.id, formBody());
      replaceTemplate(updated);
      toast.success(tr('Шаблон обновлён'));
    }
    closeDialog();
  } catch (e) {
    toast.error(message(e));
  } finally {
    saving.value = false;
  }
}

// --- действия над строкой ---
async function toggleActive(t: DocumentTemplate): Promise<void> {
  try {
    const updated = await api.updateDocTemplate(t.id, { isActive: !t.isActive });
    replaceTemplate(updated);
  } catch (e) {
    toast.error(message(e));
    await load();
  }
}

async function removeTemplate(t: DocumentTemplate): Promise<void> {
  if (!(await confirmAction(tr('Удалить шаблон «{v0}»?', { v0: t.name }), {'effect': tr('Шаблон больше нельзя будет выбрать для создания документов.'), 'scope': tr('Выбранный шаблон.'), 'undo': tr('Сохраните исходный файл заранее; шаблон можно загрузить заново.')}))) return;
  try {
    await api.deleteDocTemplate(t.id);
    templates.value = templates.value.filter((x) => x.id !== t.id);
    toast.success(tr('Шаблон удалён'));
  } catch (e) {
    toast.error(message(e));
  }
}

// --- вставка плейсхолдера в тело (в позицию курсора) ---
function insertPlaceholder(token: string): void {
  const el = (bodyRef.value as unknown as { $el?: HTMLTextAreaElement } | null)?.$el
    ?? (bodyRef.value as unknown as HTMLTextAreaElement | null);
  const textarea = el instanceof HTMLTextAreaElement ? el : null;
  if (!textarea) {
    form.body = `${form.body}${token}`;
    return;
  }
  const start = textarea.selectionStart ?? form.body.length;
  const end = textarea.selectionEnd ?? form.body.length;
  form.body = form.body.slice(0, start) + token + form.body.slice(end);
  // вернуть фокус и поставить курсор после вставленного токена
  void Promise.resolve().then(() => {
    textarea.focus();
    const pos = start + token.length;
    textarea.setSelectionRange(pos, pos);
  });
}
</script>

<template>
  <div class="mb-4 flex items-center gap-3">
    <h3 class="flex items-center gap-2 text-lg font-semibold text-foreground">
      <FileText class="size-5 text-primary" /> {{ tr('Шаблоны документов') }} </h3>
    <Badge variant="secondary">{{ templates.length }}</Badge>
    <div class="flex-1"></div>
    <Button type="button" variant="default" size="sm" @click="openCreate">
      <Plus class="size-4" /> {{ tr('Шаблон') }} </Button>
  </div>

  <p class="mb-4 text-sm text-muted-foreground"> {{ tr('Шаблон тела документа с плейсхолдерами. По нему в карточке записи генерируются версии с подставленными значениями.') }} </p>

  <Banner v-if="error" tone="danger">
    {{ error }}
  </Banner>

  <div v-else class="rounded-card border bg-card shadow-card">
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{{ tr('Название') }}</TableHead>
          <TableHead class="w-48">{{ tr('Тип объекта') }}</TableHead>
          <TableHead class="w-32">{{ tr('Формат') }}</TableHead>
          <TableHead class="w-32">{{ tr('Активен') }}</TableHead>
          <TableHead class="w-28 text-right"></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="t in templates" :key="t.id">
          <TableCell class="font-medium text-foreground">{{ t.name }}</TableCell>
          <TableCell class="text-muted-foreground">{{ typeLabel(t.objectTypeKey) }}</TableCell>
          <TableCell>
            <Badge variant="outline" class="font-normal">{{ tr(FORMAT_LABELS[t.format]) }}</Badge>
          </TableCell>
          <TableCell>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="-ml-2 h-7 gap-1.5 px-2 text-sm font-normal"
              @click="toggleActive(t)"
            >
              <span
                class="inline-block size-2 rounded-full"
                :class="t.isActive ? 'bg-primary' : 'bg-muted-foreground/40'"
              ></span>
              <span :class="t.isActive ? 'text-foreground' : 'text-muted-foreground'">
                {{ t.isActive ? tr('Активен') : tr('Выключен') }}
              </span>
            </Button>
          </TableCell>
          <TableCell class="text-right whitespace-nowrap">
            <ButtonGroup :attached="false" class="gap-0.5" :aria-label="tr('Действия с шаблоном {v0}', { v0: t.name })">
              <Button type="button" variant="ghost" size="icon-sm" :aria-label="tr('Редактировать')" @click="openEdit(t)">
                <Pencil class="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                class="text-destructive hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)]"
                :aria-label="tr('Удалить')"
                @click="removeTemplate(t)"
              >
                <Trash2 class="size-4" />
              </Button>
            </ButtonGroup>
          </TableCell>
        </TableRow>
        <TableEmpty v-if="!templates.length && !loading" :colspan="5"> {{ tr('Шаблонов пока нет') }} </TableEmpty>
      </TableBody>
    </Table>
  </div>

  <!-- диалог создания/редактирования -->
  <Dialog v-model:open="showDialog">
    <DialogContent class="sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>{{ isEdit ? tr('Редактирование шаблона') : tr('Новый шаблон документа') }}</DialogTitle>
      </DialogHeader>
      <div class="flex flex-col gap-3">
        <div class="flex flex-col gap-1.5">
          <Label>{{ tr('Название') }}</Label>
          <Input v-model="form.name" :placeholder="tr('Например, Счёт на оплату')" />
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div class="flex flex-col gap-1.5">
            <Label>{{ tr('Тип объекта') }}</Label>
            <Select
              :model-value="form.objectTypeKey"
              @update:model-value="form.objectTypeKey = ($event as string) ?? ANY_TYPE"
            >
              <SelectTrigger class="h-9 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem :value="ANY_TYPE">{{ tr('Любой тип') }}</SelectItem>
                <SelectItem v-for="t in objectTypes" :key="t.key" :value="t.key">{{ t.name }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="flex flex-col gap-1.5">
            <Label>{{ tr('Формат') }}</Label>
            <Select
              :model-value="form.format"
              @update:model-value="form.format = ($event as DocumentFormat) ?? 'markdown'"
            >
              <SelectTrigger class="h-9 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="o in FORMAT_OPTIONS" :key="o.value" :value="o.value">{{ tr(o.label) }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div class="flex flex-col gap-1.5">
          <Label>{{ tr('Тело шаблона') }}</Label>
          <Textarea
            ref="bodyRef"
            v-model="form.body"
            class="min-h-[180px] font-mono text-sm"
            :placeholder="tr('Текст документа с плейсхолдерами, например: Счёт по {{title}} на {{data.amount}} ₽')"
          />
          <!-- подсказка: доступные плейсхолдеры (клик — вставка в курсор) -->
          <div class="rounded-md border bg-muted/40 p-2.5">
            <p class="mb-1.5 text-xs font-medium text-muted-foreground"> {{ tr('Плейсхолдеры (нажмите, чтобы вставить):') }} </p>
            <div class="flex flex-wrap gap-1.5">
              <Button
                v-for="p in PLACEHOLDERS"
                :key="p.value"
                type="button"
                variant="outline"
                size="xs"
                class="h-auto gap-1 rounded-md px-2 py-1 text-xs font-normal shadow-none hover:border-primary hover:text-primary"
                :title="tr(p.label)"
                @click="insertPlaceholder(p.value)"
              >
                <code class="font-mono">{{ p.value }}</code>
              </Button>
            </div>
            <p class="mt-1.5 text-[11px] leading-snug text-muted-foreground"> {{ tr('Для полей записи используйте') }} <code class="font-mono">{{ DATA_PLACEHOLDER }}</code> {{ tr('(например') }} <code class="font-mono">{{ DATA_PLACEHOLDER_EXAMPLE }}</code>).
            </p>
            <p class="mb-1.5 mt-2.5 text-xs font-medium text-muted-foreground"> {{ tr('Договор в «Документообороте» подставляет ещё:') }} </p>
            <div class="flex flex-wrap gap-1.5">
              <Button
                v-for="p in WORKFLOW_PLACEHOLDERS"
                :key="p.value"
                type="button"
                variant="outline"
                size="xs"
                class="h-auto gap-1 rounded-md px-2 py-1 text-xs font-normal shadow-none hover:border-primary hover:text-primary"
                :title="tr(p.label)"
                :aria-label="tr('Вставить {v0}: {v1}', { v0: p.value, v1: tr(p.label) })"
                @click="insertPlaceholder(p.value)"
              >
                <code class="font-mono">{{ p.value }}</code>
              </Button>
            </div>
            <p class="mt-1.5 text-[11px] leading-snug text-muted-foreground">{{ tr(EMPTY_PLACEHOLDER_HINT) }}</p>
          </div>
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" size="default" @click="closeDialog">{{ tr('Отмена') }}</Button>
        <Button type="button" variant="default" size="default" :disabled="!canSave || saving" @click="submit">
          {{ saving ? tr('Сохранение…') : tr('Сохранить') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
