<script setup lang="ts">
// Редактор почтового фильтра: свой набор условий у каждого фильтра.
// Один диалог обслуживает и создание, и правку — режим задаёт проп `filter`.
// Компонент ничего не сохраняет сам: отдаёт наверх имя и условия.
import { computed, ref, watch } from 'vue';
import type { MailFilterConditions, MailFolderKey, SavedMailFilter } from '../api';
import { emptyConditions, describeConditions, PERIOD_LABELS } from './mail-filters';
import { folderMeta } from './mail-types';
import { useMail } from './use-mail';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { t } from '@/i18n';

const props = defineProps<{ open: boolean; filter: SavedMailFilter | null; saving?: boolean }>();
const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'save', payload: { id: number | null; name: string; conditions: MailFilterConditions }): void;
}>();

const mail = useMail();
const { mailAccounts, labels } = mail;

const name = ref('');
const draft = ref<MailFilterConditions>(emptyConditions());
const error = ref('');

// Диалог заполняется при каждом открытии: иначе правка одного фильтра показывала
// бы условия предыдущего.
watch(
  () => [props.open, props.filter?.id] as const,
  () => {
    if (!props.open) return;
    error.value = '';
    name.value = props.filter?.name ?? '';
    draft.value = props.filter ? { ...props.filter.conditions } : emptyConditions();
  },
  { immediate: true },
);

const FOLDERS: readonly MailFolderKey[] = ['inbox', 'sent', 'archive', 'starred', 'drafts', 'trash'];
const ANY_LABEL = '__any__';

function onFolderChange(v: unknown): void {
  if (typeof v === 'string') draft.value.folder = v as MailFolderKey;
}
function onAccountChange(v: unknown): void {
  if (typeof v === 'string') accountValue.value = v;
}
function onLabelChange(v: unknown): void {
  if (typeof v === 'string') draft.value.labelName = v === ANY_LABEL ? null : v;
}
function onPeriodChange(v: unknown): void {
  if (typeof v === 'string') draft.value.period = v as MailFilterConditions['period'];
}

function accountLabel(a: MailFilterConditions['account']): string {
  if (a === 'unassigned') return t('без ящика');
  const box = mailAccounts.value.find((m) => m.id === a);
  return box ? box.email : t('выбранный ящик');
}

const summary = computed(() =>
  describeConditions(draft.value, (k) => folderMeta(k).label, accountLabel),
);

// Значение выпадающего списка ящиков — строка, поэтому храним отдельно от условий.
const accountValue = computed<string>({
  get: () => (draft.value.account === null ? 'all' : String(draft.value.account)),
  set: (v) => {
    draft.value.account = v === 'all' ? null : v === 'unassigned' ? 'unassigned' : Number(v);
  },
});

function submit(): void {
  const trimmed = name.value.trim();
  if (!trimmed) {
    error.value = t('Дайте фильтру название — по нему вы будете его находить');
    return;
  }
  if (draft.value.period === 'range' && draft.value.dateFrom && draft.value.dateTo
      && draft.value.dateFrom > draft.value.dateTo) {
    error.value = t('Начало периода позже его конца — такой отбор ничего не найдёт');
    return;
  }
  emit('save', { id: props.filter?.id ?? null, name: trimmed, conditions: { ...draft.value } });
}
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent class="max-h-[90vh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{{ filter ? t('Настройки фильтра') : t('Новый фильтр') }}</DialogTitle>
      </DialogHeader>

      <div class="space-y-3">
        <Input v-model="name" :placeholder="t('Название фильтра')" autofocus />

        <div class="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2">
          <span class="text-sm text-muted-foreground">{{ t('Папка') }}</span>
          <Select :model-value="draft.folder" @update:model-value="onFolderChange">
            <SelectTrigger class="w-full min-w-0" :aria-label="t('Папка')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="f in FOLDERS" :key="f" :value="f">{{ folderMeta(f).label }}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div class="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2">
          <span class="text-sm text-muted-foreground">{{ t('Ящик') }}</span>
          <Select :model-value="accountValue" @update:model-value="onAccountChange">
            <SelectTrigger class="w-full min-w-0" :aria-label="t('Ящик')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{{ t('все ящики') }}</SelectItem>
              <SelectItem v-for="b in mailAccounts" :key="b.id" :value="String(b.id)">{{ b.email }}</SelectItem>
              <SelectItem value="unassigned">{{ t('без ящика') }}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <label class="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2">
          <span class="text-sm text-muted-foreground">{{ t('От кого') }}</span>
          <Input v-model="draft.from" :placeholder="t('имя или адрес отправителя')" class="h-9" />
        </label>

        <label class="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2">
          <span class="text-sm text-muted-foreground">{{ t('Тема') }}</span>
          <Input v-model="draft.subject" :placeholder="t('слово в теме письма')" class="h-9" />
        </label>

        <label class="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2">
          <span class="text-sm text-muted-foreground">{{ t('В письме') }}</span>
          <Input v-model="draft.query" :placeholder="t('слово в тексте письма')" class="h-9" />
        </label>

        <div class="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2">
          <span class="text-sm text-muted-foreground">{{ t('Метка') }}</span>
          <Select :model-value="draft.labelName ?? ANY_LABEL" @update:model-value="onLabelChange">
            <SelectTrigger class="w-full min-w-0" :aria-label="t('Метка')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem :value="ANY_LABEL">{{ t('любая') }}</SelectItem>
              <SelectItem v-for="l in labels" :key="l.id" :value="l.name">{{ l.name }}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div class="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2">
          <span class="text-sm text-muted-foreground">{{ t('Период') }}</span>
          <Select :model-value="draft.period" @update:model-value="onPeriodChange">
            <SelectTrigger class="w-full min-w-0" :aria-label="t('Период')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="p in PERIOD_LABELS" :key="p.value" :value="p.value">{{ t(p.label) }}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div v-if="draft.period === 'range'" class="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2">
          <span class="text-sm text-muted-foreground">{{ t('Даты') }}</span>
          <div class="flex min-w-0 items-center gap-2">
            <input
              :value="draft.dateFrom ?? ''" type="date"
              class="h-9 w-full min-w-0 rounded-lg border border-control bg-surface-card px-2 text-sm"
              @change="draft.dateFrom = ($event.target as HTMLInputElement).value || null"
            />
            <span class="shrink-0 text-sm text-muted-foreground">—</span>
            <input
              :value="draft.dateTo ?? ''" type="date"
              class="h-9 w-full min-w-0 rounded-lg border border-control bg-surface-card px-2 text-sm"
              @change="draft.dateTo = ($event.target as HTMLInputElement).value || null"
            />
          </div>
        </div>

        <div class="grid grid-cols-[6rem_minmax(0,1fr)] items-start gap-2">
          <span class="pt-1 text-sm text-muted-foreground">{{ t('Признаки') }}</span>
          <div class="space-y-1.5">
            <label class="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox :model-value="draft.unreadOnly" :aria-label="t('только непрочитанные')" @update:model-value="draft.unreadOnly = $event === true" />
              <span>{{ t('только непрочитанные') }}</span>
            </label>
            <label class="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox :model-value="draft.withAttachments" :aria-label="t('только с вложениями')" @update:model-value="draft.withAttachments = $event === true" />
              <span>{{ t('только с вложениями') }}</span>
            </label>
            <label class="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox :model-value="draft.starredOnly" :aria-label="t('только избранные')" @update:model-value="draft.starredOnly = $event === true" />
              <span>{{ t('только избранные') }}</span>
            </label>
          </div>
        </div>

        <p class="rounded-md bg-muted px-2.5 py-2 text-xs leading-snug text-muted-foreground"> {{ t('Отбирает:') }} {{ summary }}
        </p>

        <p v-if="error" class="text-xs text-destructive">{{ error }}</p>
      </div>

      <DialogFooter>
        <Button variant="ghost" :disabled="saving" @click="emit('update:open', false)">{{ t('Отмена') }}</Button>
        <!-- Кнопка блокируется на время сохранения: иначе второе нажатие на
             медленной сети создаёт второй такой же фильтр. -->
        <Button :disabled="saving" @click="submit">{{ saving ? t('Сохранение…') : t('Сохранить') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
