<script setup lang="ts">
import { computed } from 'vue';
import type { CapabilityKey } from '@avateam/shared';
import { canMutateCapability, hasCapability } from './index';

const props = withDefaults(
  defineProps<{
    capability: CapabilityKey;
    requireMutation?: boolean;
  }>(),
  {
    requireMutation: false,
  },
);

const allowed = computed(() => (
  props.requireMutation
    ? canMutateCapability(props.capability)
    : hasCapability(props.capability)
));
</script>

<template>
  <slot v-if="allowed" />
  <slot v-else name="fallback" />
</template>
