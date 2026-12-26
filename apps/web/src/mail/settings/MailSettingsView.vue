<script setup lang="ts">
// Вкладка «Вид»: плотность списка, область чтения, группировка в переписки,
// помечать прочитанным при открытии, сортировка по умолчанию, строк превью.
import { Label } from '@/components/ui/label';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import MailToggle from './MailToggle.vue';
import MailSegmented from './MailSegmented.vue';
import type { MailSettingsDraft } from './mail-settings-draft';
import type { MailDensity, MailReadingPane, MailSortPref } from '../../api';
import {
  DENSITY_OPTIONS, READING_PANE_OPTIONS, SORT_OPTIONS, PREVIEW_LINES_OPTIONS,
} from './mail-settings-options';
import { t } from '@/i18n';

const props = defineProps<{ draft: MailSettingsDraft }>();

// reka Select работает со string-значениями; маппим тип сортировки ↔ строка.
function onSortChange(v: unknown): void {
  if (typeof v === 'string') props.draft.defaultSort = v as MailSortPref;
}
function onPreviewChange(v: unknown): void {
  if (typeof v === 'string') props.draft.previewLines = Number(v);
}
</script>

<template>
  <div class="space-y-5">
    <MailSegmented
      :model-value="draft.density"
      :options="DENSITY_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))"
      :label="t('Плотность списка')"
      @update:model-value="(v: MailDensity) => (draft.density = v)"
    />

    <MailSegmented
      :model-value="draft.readingPane"
      :options="READING_PANE_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))"
      :label="t('Область чтения')"
      @update:model-value="(v: MailReadingPane) => (draft.readingPane = v)"
    />

    <MailToggle
      v-model="draft.threadView"
      :label="t('Группировать письма в переписки')"
      :hint="t('Выключите, чтобы видеть плоский список писем без объединения в треды.')"
    />

    <MailToggle
      v-model="draft.markReadOnOpen"
      :label="t('Помечать прочитанным при открытии')"
      :hint="t('Иначе письмо останется непрочитанным, пока вы не отметите вручную.')"
    />

    <div class="space-y-1.5">
      <Label class="text-sm font-medium text-foreground">{{ t('Сортировка по умолчанию') }}</Label>
      <Select :model-value="draft.defaultSort" @update:model-value="onSortChange">
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem v-for="o in SORT_OPTIONS" :key="o.value" :value="o.value">{{ t(o.label) }}</SelectItem>
        </SelectContent>
      </Select>
    </div>

    <div class="space-y-1.5">
      <Label class="text-sm font-medium text-foreground">{{ t('Строк превью в списке') }}</Label>
      <Select :model-value="String(draft.previewLines)" @update:model-value="onPreviewChange">
        <SelectTrigger class="w-28"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem v-for="o in PREVIEW_LINES_OPTIONS" :key="o.value" :value="String(o.value)">
            {{ o.label }}
          </SelectItem>
        </SelectContent>
      </Select>
    </div>
  </div>
</template>
