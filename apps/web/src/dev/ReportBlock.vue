<script setup lang="ts">
// Блок «Отчётов»: карточка с серой шапкой, заголовком и подписью справа.
import { Card } from '@/components/ui/card';

defineProps<{ title: string; hint?: string }>();
</script>

<template>
  <Card class="min-w-0 overflow-hidden">
    <header class="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border/60 bg-muted/50 px-4 py-2">
      <h2 class="min-w-0 grow text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ title }}</h2>
      <span v-if="hint" class="text-[13px] text-muted-foreground">{{ hint }}</span>
      <slot name="actions" />
    </header>
    <slot />
  </Card>
</template>
