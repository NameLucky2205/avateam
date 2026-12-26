<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { cn } from '@/lib/utils';

const props = defineProps<{ class?: HTMLAttributes['class'] }>();
</script>

<template>
  <div :class="cn('rounded-card border border-border-card bg-surface-card text-card-foreground shadow-card', props.class)">
    <slot />
  </div>
</template>
