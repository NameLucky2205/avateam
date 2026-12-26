<script setup lang="ts">
import { computed } from 'vue';
import type { HolidayPreferences, HolidayTheme } from '@avateam/shared';

const props = defineProps<{ theme: HolidayTheme; preferences: HolidayPreferences }>();
const kind = computed(() => props.preferences.mode === 'off' ? 'plain' : props.preferences.loader);
</script>

<template>
  <svg
    viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false"
    class="inline-block shrink-0" :class="{ moving: preferences.mode === 'festive' }"
    :style="{ '--holiday-color': theme.color }"
  >
    <g v-if="kind === 'orange'">
      <circle cx="16" cy="16" r="15" fill="#fff5db" stroke="#f08a29" stroke-width="2" />
      <path v-for="i in 8" :key="i" class="slice" :style="{ animationDelay: (i - 8) * 0.16 + 's' }"
        :transform="`rotate(${i * 45} 16 16)`" fill="#fb952a" d="M16.6 13.5L16.6 3.2A12.8 12.8 0 0 1 24.6 6.5L18 14.6Z" />
    </g>
    <g v-else-if="kind === 'snowflake'" class="turn" stroke="#579dde" stroke-linecap="round" stroke-linejoin="round" stroke-width="2">
      <path v-for="i in 6" :key="i" :transform="`rotate(${i * 60} 16 16)`" d="M16 16V2M11.5 5.5L16 10L20.5 5.5" />
    </g>
    <g v-else-if="kind === 'bauble'" class="swing">
      <circle cx="16" cy="3.5" r="2.5" stroke="#d09c3b" stroke-width="1.8" />
      <rect x="11" y="5" width="10" height="6" rx="1.5" fill="#eaba63" />
      <circle cx="16" cy="19" r="11.5" fill="#d53e54" />
      <path d="M5 16Q12 23 25 12M6 22Q14 28 27 17" stroke="white" stroke-width="2.5" />
      <ellipse cx="12" cy="12.5" rx="3" ry="1.6" transform="rotate(-32 12 12.5)" fill="white" opacity=".65" />
    </g>
    <text v-else-if="kind === 'symbol'" class="swing" x="16" y="25" text-anchor="middle" font-size="24" fill="var(--holiday-color)">{{ theme.icon }}</text>
    <circle v-else class="turn" cx="16" cy="16" r="12" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="56 20" />
  </svg>
</template>

<style scoped>
@media screen and (prefers-reduced-motion: no-preference) {
  .moving .slice { animation: ripen 1.28s infinite; }
  .moving .turn { transform-origin: center; animation: turn 1.5s linear infinite; }
  .moving .swing { transform-origin: top center; animation: swing 1.4s ease-in-out infinite alternate; }
}
@keyframes ripen { 0%, 75%, 100% { opacity: 1; } 25% { opacity: .14; } }
@keyframes turn { to { transform: rotate(360deg); } }
@keyframes swing { from { transform: rotate(-9deg); } to { transform: rotate(9deg); } }
</style>
