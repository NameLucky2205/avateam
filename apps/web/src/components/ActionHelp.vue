<script setup lang="ts">
import type { ActionHelp } from '../lib/action-help';
defineProps<ActionHelp>();
</script>

<template>
  <dl class="space-y-1 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
    <div><dt class="inline font-medium text-foreground">Что произойдёт: </dt><dd class="inline">{{ effect }}</dd></div>
    <div><dt class="inline font-medium text-foreground">Затронет: </dt><dd class="inline">{{ scope }}</dd></div>
    <div><dt class="inline font-medium text-foreground">Как отменить: </dt><dd class="inline">{{ undo }}</dd></div>
  </dl>
</template>
