<script setup lang="ts">
// Знак Team ERP V5-B «Разрезной пик + Орбита» в единой плоской оптике.
// Светлая, тёмная и контрастная (.hc) темы переключаются через CSS-переменные градиента ниже.
import { useId } from 'vue';
import { V5B_LOGO_PATH_D } from '@avateam/design-kit';

withDefaults(defineProps<{ size?: number; wordmark?: boolean; label?: string }>(), {
  size: 32,
  wordmark: false,
  label: 'Team ERP',
});

const gradId = useId();
</script>

<template>
  <span class="inline-flex shrink-0 items-center gap-2.5" :role="wordmark ? undefined : 'img'" :aria-label="wordmark ? undefined : label">
    <svg
      :width="size"
      :height="size"
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      class="ds-logo v5b-logo shrink-0"
    >
      <defs>
        <linearGradient :id="gradId" x1="12" y1="12" x2="54" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0%" class="v5b-stop-0" />
          <stop offset="48%" class="v5b-stop-1" />
          <stop offset="100%" class="v5b-stop-2" />
        </linearGradient>
      </defs>
      <path :fill="`url(#${gradId})`" fill-rule="evenodd" :d="V5B_LOGO_PATH_D" />
    </svg>
    <span v-if="wordmark" class="ds-logo-wordmark">Team ERP</span>
  </span>
</template>

<style>
.v5b-logo {
  --v5b-c0: #5865f2;
  --v5b-c1: #0095c7;
  --v5b-c2: #0ea366;
}
html.dark .v5b-logo {
  --v5b-c0: #8f98ff;
  --v5b-c1: #6be4ff;
  --v5b-c2: #6dffb0;
}
html.hc .v5b-logo {
  --v5b-c0: var(--foreground);
  --v5b-c1: var(--foreground);
  --v5b-c2: var(--foreground);
}
.v5b-stop-0 { stop-color: var(--v5b-c0); }
.v5b-stop-1 { stop-color: var(--v5b-c1); }
.v5b-stop-2 { stop-color: var(--v5b-c2); }
</style>
