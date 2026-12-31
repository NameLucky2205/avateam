<script setup lang="ts">
import { onMounted } from 'vue';
import type { HolidayTheme } from '@avateam/shared';
import { ChevronRight, X } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import HolidayLandscape from './HolidayLandscape.vue';

defineProps<{ theme: HolidayTheme; onCloseToast: () => void; isPaused?: boolean }>();
const emit = defineEmits<{ configure: []; shown: [] }>();
onMounted(() => emit('shown'));
</script>

<template>
  <div class="relative w-full overflow-hidden rounded-xl border bg-card text-card-foreground shadow-lg" :style="{ '--accent-holiday': theme.color }">
    <Button
      type="button"
      variant="ghost"
      size="default"
      class="welcome flex h-auto w-full items-center justify-start gap-3 whitespace-normal rounded-none border-0 p-3 pr-9 text-left font-normal focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
      @click="emit('configure')"
    >
      <span class="grid size-[4.5rem] shrink-0 place-items-center overflow-hidden rounded-lg text-3xl" :style="{ backgroundColor: theme.color + '20' }" aria-hidden="true">
        <HolidayLandscape v-if="theme.effect === 'snow'" class="size-full!" />
        <template v-else>{{ theme.icon }}</template>
      </span>
      <span class="min-w-0">
        <span class="block break-words text-sm font-semibold leading-5">{{ t(theme.title) }}</span>
        <span class="mt-0.5 block text-xs leading-4 text-muted-foreground">{{ t('Праздничное оформление включено') }}</span>
        <span class="mt-1.5 flex items-center gap-0.5 text-xs font-semibold text-primary">
          {{ t('Настроить в профиле') }} <ChevronRight class="size-3.5" aria-hidden="true" />
        </span>
      </span>
    </Button>
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      class="absolute right-0.5 top-0.5 text-muted-foreground hover:text-foreground"
      :aria-label="t('Закрыть уведомление')"
      @click="onCloseToast"
    >
      <X class="size-4" aria-hidden="true" />
    </Button>
  </div>
</template>

<style scoped>
.welcome { background: linear-gradient(110deg, color-mix(in srgb, var(--accent-holiday) 9%, transparent), transparent 80%); }
.welcome:hover { background-color: color-mix(in srgb, var(--accent-holiday) 6%, transparent); }
</style>
