<script setup lang="ts">
// Окно «Что нового»: то, что сотрудник ещё не видел после обновления.
//
// Заголовок говорит, что произошло: вышла версия или это обновление текущей,
// и сколько новинок и исправлений. Ниже — по разделам. «Все версии» ведёт на
// страницу «О программе»: там вся история версий с их составом.
import { computed } from 'vue';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Sparkles } from '@/components/icons';
import WhatsNewSections from './WhatsNewSections.vue';
import { useWhatsNew } from './use-whats-new';
import { countLine, headline } from './whats-new-view';
import { activeHoliday, holidayDialogOpen } from '../holidays/state';
import { t } from '@/i18n';

const emit = defineEmits<{ (e: 'about'): void; (e: 'help'): void }>();
const wn = useWhatsNew();

const description = computed(() => {
  const s = wn.state.value;
  if (!s) return '';
  const count = countLine(s.entries);
  return count ? `${headline(s)} · ${count}` : headline(s);
});

function onOpenChange(value: boolean): void {
  if (!value) void wn.close();
}
</script>

<template>
  <Dialog :open="wn.open.value" @update:open="onOpenChange">
    <DialogContent class="flex max-h-[85vh] flex-col sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>{{ t('Что нового') }}</DialogTitle>
        <DialogDescription>{{ description }}</DialogDescription>
      </DialogHeader>

      <div v-if="wn.state.value" class="min-h-0 flex-1 overflow-y-auto pr-1">
        <WhatsNewSections v-if="wn.state.value.entries.length" :entries="wn.state.value.entries" />
        <p v-else class="text-sm text-muted-foreground"> {{ t('В неё вошли изменения, которые вы уже видели. Весь состав — в «Все версии».') }} </p>
      </div>

      <DialogFooter class="gap-2 sm:justify-between">
        <div class="flex flex-wrap items-center gap-1.5">
          <Button type="button" variant="outline" size="sm" @click="emit('about')">{{ t('Все версии') }}</Button>
          <Button type="button" variant="outline" size="sm" @click="emit('help')">{{ t('Справка (F1)') }}</Button>
          <Button v-if="activeHoliday" type="button" variant="outline" size="sm" @click="wn.close(); holidayDialogOpen = true">
            <Sparkles class="size-4" aria-hidden="true" /> {{ t('Настроить оформление') }}
          </Button>
        </div>
        <Button type="button" variant="default" size="sm" @click="wn.close()">{{ t('Понятно') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
