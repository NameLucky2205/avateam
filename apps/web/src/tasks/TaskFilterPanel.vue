<script setup lang="ts">
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import TaskScopePicker from './TaskScopePicker.vue';

withDefaults(defineProps<{ mobile: boolean; title?: string; taskScope?: boolean }>(), {
  title: 'Фильтры задач',
  taskScope: true,
});
const open = defineModel<boolean>('open', { default: false });
</script>

<template>
  <Sheet v-if="mobile" v-model:open="open">
    <SheetContent side="left" class="w-[min(21rem,92vw)] gap-3 overflow-y-auto p-4" :description="taskScope ? 'Выберите исполнителя или фильтр списка' : 'Выберите папку или фильтр'">
      <SheetTitle class="pr-8">{{ title }}</SheetTitle>
      <TaskScopePicker v-if="taskScope" class="flex-wrap" />
      <slot />
    </SheetContent>
  </Sheet>
  <slot v-else />
</template>
