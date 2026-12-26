<script setup lang="ts">
import { computed } from 'vue';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import TaskScopePicker from './TaskScopePicker.vue';
import { t } from '@/i18n';

const props = withDefaults(defineProps<{ mobile: boolean; title?: string; taskScope?: boolean }>(), {
  taskScope: true,
});
const resolvedTitle = computed(() => props.title ?? t('Фильтры задач'));
const open = defineModel<boolean>('open', { default: false });
</script>

<template>
  <Sheet v-if="mobile" v-model:open="open">
    <SheetContent side="left" class="w-[min(21rem,92vw)] gap-3 overflow-y-auto p-4" :description="taskScope ? t('Выберите исполнителя или фильтр списка') : t('Выберите папку или фильтр')">
      <SheetTitle class="pr-8">{{ resolvedTitle }}</SheetTitle>
      <TaskScopePicker v-if="taskScope" class="flex-wrap" />
      <slot />
    </SheetContent>
  </Sheet>
  <slot v-else />
</template>
