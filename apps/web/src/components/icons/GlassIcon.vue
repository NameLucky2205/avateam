<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { GlassIcon as DesignKitGlassIcon } from '@avateam/design-kit/vue';
import { cn } from '@/lib/utils';
import type { GlassIconName, GlassIconVariant } from './glass-icons';

const props = withDefaults(defineProps<{
  name: GlassIconName;
  size?: number;
  theme?: 'auto' | 'light' | 'dark';
  variant?: GlassIconVariant;
  class?: HTMLAttributes['class'];
}>(), {
  size: 20,
  theme: 'auto',
  variant: 'glass',
});
</script>

<template>
  <DesignKitGlassIcon
    :name="props.name"
    :size="props.size"
    :theme="props.theme"
    :variant="props.variant"
    :class="cn('glass-icon', props.class)"
  />
</template>
