<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { mailRulePrompt } from './mail-rule-prompt';
import { t } from '@/i18n';

function onAccountChange(v: unknown): void {
  if (typeof v === 'string') account.value = v;
}

const { pending, finish } = mailRulePrompt;
const account = ref('all');
const overrideManual = ref(true);
watch(pending, (context) => {
  account.value = context?.account == null ? 'all' : String(context.account);
  overrideManual.value = true;
});
function apply(scope: 'folder' | 'mailbox'): void {
  if (!pending.value) return;
  const existingAccount = pending.value.ruleMailbox
    ? (typeof pending.value.account === 'number' ? pending.value.account : null)
    : (account.value === 'all' ? null : account.value === 'unassigned' ? 'unassigned' : Number(account.value));
  finish({
    applyToExisting: true,
    existingAccount,
    existingFolder: scope === 'folder' ? pending.value.folder : null,
    overrideManual: overrideManual.value,
  });
}
onBeforeUnmount(() => finish(null));
</script>

<template>
  <Dialog :open="pending !== null" @update:open="(open) => { if (!open) finish(null); }">
    <DialogContent class="z-[var(--z-modal,60)] w-[min(36rem,calc(100vw-2rem))] max-w-none" :description="t('Выбор области применения почтового правила')">
      <DialogHeader>
        <DialogTitle>{{ t('Применить правило к существующим письмам?') }}</DialogTitle>
        <DialogDescription v-if="pending"> {{ t('Условие:') }} {{ pending.pattern }}.
          <template v-if="pending.actions">{{ t('Действия:') }} {{ pending.actions }}.</template>
          <template v-else>{{ t('Полка: «') }}{{ pending.target }}».</template>
          <template v-if="pending.ruleMailbox">{{ t('Правило будет действовать на новые входящие ящика') }} {{ pending.ruleMailbox }}.</template>
          <template v-else>{{ t('Правило будет действовать на новые входящие во всех ваших ящиках.') }}</template>
        </DialogDescription>
      </DialogHeader>
      <template v-if="pending">
        <div v-if="pending.ruleMailbox" class="grid gap-1.5 text-sm">
          <span>{{ t('Где обработать существующие письма') }}</span>
          <p
            class="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-foreground"
            data-testid="mail-rule-apply-locked-mailbox"
          >
            {{ pending.ruleMailbox }}
          </p>
        </div>
        <div v-else class="grid gap-1.5 text-sm">
          <span>{{ t('Где обработать существующие письма') }}</span>
          <Select :model-value="account" @update:model-value="onAccountChange">
            <SelectTrigger class="w-full" :aria-label="t('Ящик для применения правила')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{{ t('Все мои ящики') }}</SelectItem>
              <SelectItem v-for="box in pending.accounts" :key="box.id" :value="String(box.id)">{{ box.email }}</SelectItem>
              <SelectItem value="unassigned">{{ t('Без ящика') }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <label class="flex cursor-pointer items-center gap-2 text-sm">
          <Checkbox :model-value="overrideManual" :aria-label="t('Заменить также полку, выбранную вручную')" @update:model-value="overrideManual = $event === true" />
          <span>{{ t('Заменить также полку, выбранную вручную') }}</span>
        </label>
        <p class="text-xs text-muted-foreground"> {{ t('Будут обработаны все полученные письма, подходящие под условие, включая не загруженные в список.') }} <template v-if="pending.movesFolder">{{ t('Подходящие письма будут переложены в папку правила.') }}</template>
          <template v-else>{{ t('Письма сохранят свои папки: архив, спам и корзина не вернутся во «Входящие».') }}</template> {{ t('При выборе «Только новые» существующие письма останутся без изменений.') }} </p>
        <div class="grid gap-2">
          <Button @click="apply('mailbox')">{{ t('Применить ко всему ящику') }}</Button>
          <Button variant="outline" @click="apply('folder')">{{ t('Применить к папке «') }}{{ pending.folderLabel }}»</Button>
          <Button variant="outline" @click="finish({ applyToExisting: false })">{{ t('Только новые письма') }}</Button>
          <Button variant="ghost" @click="finish(null)">{{ t('Отмена') }}</Button>
        </div>
      </template>
    </DialogContent>
  </Dialog>
</template>
