<script setup lang="ts">
import { computed } from 'vue';
import type { HolidayPreferences, HolidayTheme } from '@avateam/shared';
import { currentUser } from '../auth';
import { t } from '@/i18n';
import UserAvatar from '../profile/UserAvatar.vue';
import HolidayEffects from './HolidayEffects.vue';
import HolidayLandscape from './HolidayLandscape.vue';
import HolidayProgress from './HolidayProgress.vue';
import HolidayLoader from './HolidayLoader.vue';

const props = defineProps<{ theme: HolidayTheme; preferences: HolidayPreferences }>();
const enabled = computed(() => props.preferences.mode !== 'off');
const winter = computed(() => enabled.value && props.theme.effect === 'snow');
</script>

<template>
  <div
    class="sample relative isolate flex min-w-0 items-center overflow-hidden rounded-xl border"
    :class="{ winter, tinted: enabled && !winter }"
    :style="{ '--tint': theme.color }"
    :aria-label="t('Предпросмотр оформления')"
  >
    <HolidayLandscape v-if="winter" class="landscape pointer-events-none absolute inset-y-0 right-0 h-full" />
    <div class="detail relative flex min-w-0 items-center gap-2 sm:gap-3">
      <UserAvatar v-if="currentUser" :user-id="currentUser.id" :name="currentUser.name" :holiday-icon="enabled ? preferences.badge : ''" class="size-9 ring-2 ring-current/15 sm:size-10" />
      <div class="grid min-w-0 flex-1 gap-2">
        <div class="flex items-center justify-between gap-2 text-sm font-semibold">
          <span class="truncate">{{ enabled ? (theme.title ? t(theme.title) : t('Свой праздник')) : t('Без украшений') }}</span>
          <span class="count shrink-0 text-xs font-normal opacity-80">{{ t('3 из 5') }}</span>
        </div>
        <HolidayProgress :theme="theme" :preferences="preferences" :percent="60" :class="{ 'bg-white/25': winter }" />
      </div>
      <HolidayLoader :theme="theme" :preferences="preferences" class="size-6 shrink-0 sm:size-8" />
    </div>
    <HolidayEffects v-if="preferences.mode === 'festive' && theme.effect !== 'none'" :theme="theme" :preferences="preferences" preview />
  </div>
</template>

<style scoped>
.sample {
  container-type: inline-size;
  height: 5.25rem;
  background: var(--card);
}
.detail { width: 100%; padding-inline: 1rem; }
.tinted {
  background:
    radial-gradient(ellipse at top right, color-mix(in srgb, var(--tint) 20%, transparent), transparent 70%),
    linear-gradient(110deg, color-mix(in srgb, var(--tint) 13%, var(--card)), var(--card));
}
.winter {
  color: #f0fbff;
  background: linear-gradient(135deg, #08283b, #104c57 52%, #103b48);
  border-color: #1d5668;
}
.landscape {
  width: min(48%, 16rem);
  mask-image: linear-gradient(to right, transparent, black 27%);
}
.winter .detail { width: max(57%, calc(100% - 14rem)); }
@container (max-width: 425px) {
  .winter .count { display: none; }
  .winter .detail { width: 63%; padding-inline: .75rem 0; }
  .landscape { width: 40%; }
}
@container (max-width: 325px) {
  .winter .detail { width: 68%; }
  .landscape { width: 36%; }
}
@media (min-width: 640px) and (min-height: 640px) {
  .sample { height: 6.5rem; }
}
</style>
