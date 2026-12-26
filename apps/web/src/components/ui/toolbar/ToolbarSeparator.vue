<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { cn } from '@/lib/utils';

const props = defineProps<{ class?: HTMLAttributes['class'] }>();
</script>

<template>
  <span
    role="separator"
    aria-orientation="vertical"
    :class="cn('mx-0.5 h-5 w-px shrink-0 bg-border', props.class)"
  />
</template>
