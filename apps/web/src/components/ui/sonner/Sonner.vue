<script setup lang="ts">
import { computed } from 'vue';
import { Toaster as Sonner, type ToasterProps } from 'vue-sonner';
import 'vue-sonner/style.css';
import { isDark } from '@/theme';

// Пропсы прокидываются напрямую в vue-sonner; дефолты ниже — обёртка под
// токены shadcn и @avateam/design-kit v2.2 (--tone-* с контрастом >= 5.5:1).
const props = withDefaults(defineProps<ToasterProps>(), {
  position: 'bottom-right',
  richColors: true,
});

const resolvedTheme = computed<NonNullable<ToasterProps['theme']>>(
  () => props.theme ?? (isDark.value ? 'dark' : 'light'),
);
</script>

<template>
  <Sonner
    class="toaster group"
    v-bind="props"
    :theme="resolvedTheme"
    :toast-options="{
      classes: {
        toast:
          'group toast group-[.toaster]:bg-surface-popover group-[.toaster]:text-popover-foreground group-[.toaster]:border group-[.toaster]:border-border-popover group-[.toaster]:shadow-popover group-[.toaster]:rounded-toast',
        description: 'group-[.toast]:text-muted-foreground',
        success: 'group-[.toaster]:[&_[data-icon]]:text-[var(--tone-success-fg)]',
        error: 'group-[.toaster]:[&_[data-icon]]:text-[var(--tone-danger-fg)]',
        warning: 'group-[.toaster]:[&_[data-icon]]:text-[var(--tone-warning-fg)]',
        info: 'group-[.toaster]:[&_[data-icon]]:text-[var(--tone-info-fg)]',
        actionButton:
          'group-[.toast]:bg-primary group-[.toast]:text-primary-foreground group-[.toast]:rounded-md',
        cancelButton:
          'group-[.toast]:bg-muted group-[.toast]:text-muted-foreground group-[.toast]:rounded-md',
      },
      ...(props.toastOptions ?? {}),
    }"
  />
</template>

<style>
[data-sonner-toaster].toaster[data-sonner-theme='light'],
[data-sonner-toaster].toaster[data-sonner-theme='dark'] {
  --normal-bg: var(--surface-popover);
  --normal-border: var(--border-surface-popover);
  --normal-text: var(--popover-foreground);
  --success-bg: var(--tone-success-bg);
  --success-border: var(--tone-success-border);
  --success-text: var(--tone-success-fg);
  --info-bg: var(--tone-info-bg);
  --info-border: var(--tone-info-border);
  --info-text: var(--tone-info-fg);
  --warning-bg: var(--tone-warning-bg);
  --warning-border: var(--tone-warning-border);
  --warning-text: var(--tone-warning-fg);
  --error-bg: var(--tone-danger-bg);
  --error-border: var(--tone-danger-border);
  --error-text: var(--tone-danger-fg);
}
</style>
