<script setup lang="ts">
// Вкладка «Общие»: адрес ящика (read-only), имя отправителя, подпись.
// draft — локальный редактируемый объект диалога (reactive), биндим напрямую через
// v-model к его полям; общий стор остаётся иммутабельным (меняется только при save).
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Mail } from '@/components/icons';
import SignatureEditor from './SignatureEditor.vue';
import type { MailSettingsDraft } from './mail-settings-draft';
import { MAIL_BRANDS, MAIL_BRAND_KEYS, type MailBrandKey } from '@avateam/shared';
import { t } from '@/i18n';

const NO_BRAND = '__none__';
const brandOptions = MAIL_BRAND_KEYS.map((key) => ({ key, name: MAIL_BRANDS[key].name }));

const props = defineProps<{ draft: MailSettingsDraft; email: string }>();

function onBrandChange(v: unknown): void {
  if (typeof v !== 'string') return;
  props.draft.defaultBrand = v === NO_BRAND ? null : (v as MailBrandKey);
}
</script>

<template>
  <div class="space-y-4">
    <div class="space-y-1.5">
      <Label class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        <Mail class="size-3.5" /> {{ t('Адрес ящика') }} </Label>
      <Input :model-value="email" readonly disabled class="bg-muted/50 text-muted-foreground" />
    </div>

    <div class="space-y-1.5">
      <Label for="ms-name" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Имя отправителя') }} </Label>
      <Input id="ms-name" v-model="draft.displayName" :placeholder="t('Например: Иван Иванов')" />
      <p class="text-xs text-muted-foreground">{{ t('Показывается получателям в поле «От кого».') }}</p>
    </div>

    <div class="space-y-1.5">
      <Label for="ms-signature" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Подпись') }} </Label>
      <SignatureEditor v-model="draft.signature" :placeholder="t('С уважением,\nИван Иванов')" />
      <p class="text-xs text-muted-foreground"> {{ t('Автоматически добавляется в конец новых писем и ответов. Форматирование, цвет текста и фона, ссылки и логотип компании (кнопка с картинкой) — сохранятся в письме.') }} </p>
    </div>

    <div class="space-y-1.5">
      <Label for="ms-brand" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Оформление писем') }} </Label>
      <Select :model-value="draft.defaultBrand ?? NO_BRAND" @update:model-value="onBrandChange">
        <SelectTrigger id="ms-brand" :aria-label="t('Оформление писем')">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem :value="NO_BRAND">{{ t('Без оформления') }}</SelectItem>
          <SelectItem v-for="o in brandOptions" :key="o.key" :value="o.key">{{ o.name }}</SelectItem>
        </SelectContent>
      </Select>
      <p class="text-xs text-muted-foreground"> {{ t('Фирменная шапка с логотипом и подвал с контактами в новых письмах. В окне письма оформление можно сменить для конкретного письма (поле «Стиль»).') }} </p>
    </div>
  </div>
</template>
