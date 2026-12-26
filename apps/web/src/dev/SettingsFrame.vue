<script setup lang="ts">
// Одна форма настройки — в двух местах: окном поверх доски и частью экрана
// «Настройки проекта» (GitLab #397). Содержимое и сохранение у формы общие,
// меняется только обрамление, поэтому двух правд об одной настройке нет.
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';

defineOptions({ inheritAttrs: false });
defineProps<{
  open: boolean;
  /** Показать на странице, а не окном. Заголовок тогда даёт сам экран. */
  inline?: boolean;
  title: string;
  /** Видимое пояснение под заголовком. */
  description?: string;
  /** Пояснение только для чтения с экрана. */
  srDescription?: string;
  contentClass?: string;
  footerClass?: string;
}>();
const emit = defineEmits<{ (e: 'update:open', value: boolean): void }>();
</script>

<template>
  <div v-if="inline" class="space-y-3" v-bind="$attrs">
    <p v-if="description" class="text-xs text-muted-foreground">{{ description }}</p>
    <slot />
    <div v-if="$slots.footer" class="flex flex-wrap justify-end gap-2 border-t border-border pt-3" :class="footerClass">
      <slot name="footer" />
    </div>
  </div>
  <Dialog v-else :open="open" @update:open="(value) => emit('update:open', value)">
    <DialogContent :class="contentClass" :description="srDescription">
      <DialogHeader>
        <DialogTitle>{{ title }}</DialogTitle>
        <DialogDescription v-if="description">{{ description }}</DialogDescription>
      </DialogHeader>
      <slot />
      <DialogFooter v-if="$slots.footer" :class="footerClass"><slot name="footer" /></DialogFooter>
    </DialogContent>
  </Dialog>
</template>
