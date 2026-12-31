<script setup lang="ts">
import { computed, inject, onUnmounted, type HTMLAttributes } from 'vue';
import { DialogDescription, type DialogDescriptionProps, useForwardProps } from 'reka-ui';
import { cn } from '@/lib/utils';
import { DIALOG_DESCRIPTION_REGISTER_KEY } from './description-context';

const props = defineProps<DialogDescriptionProps & { class?: HTMLAttributes['class'] }>();

const registerDescription = inject(DIALOG_DESCRIPTION_REGISTER_KEY, null);
const unregisterDescription = registerDescription?.();
onUnmounted(() => unregisterDescription?.());

const delegated = computed(() => {
  const { class: _ignored, ...rest } = props;
  return rest;
});
const forwarded = useForwardProps(delegated);
</script>

<template>
  <DialogDescription v-bind="forwarded" :class="cn('text-sm text-muted-foreground', props.class)">
    <slot />
  </DialogDescription>
</template>
