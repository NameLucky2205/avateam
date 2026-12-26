<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue';
import { useElementSize } from '@vueuse/core';
import type { HolidayPreferences, HolidayTheme } from '@avateam/shared';
import { useReducedMotion } from '@/composables/useReducedMotion';
import { particleStyles } from './effects';
import { holidayState } from './state';

const HOLIDAY_EFFECTS_OPT_IN_KEY = 'avateam-holiday-effects';

function readStoredEffectsOptIn(): boolean | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(HOLIDAY_EFFECTS_OPT_IN_KEY);
    if (raw === '1' || raw === 'true' || raw === 'on') return true;
    if (raw === '0' || raw === 'false' || raw === 'off') return false;
  } catch {
    // ignore storage errors
  }
  return null;
}

const props = defineProps<{ theme: HolidayTheme; preferences: HolidayPreferences; preview?: boolean }>();
const reduced = useReducedMotion();
const frame = ref<HTMLDivElement>();
const { width, height } = useElementSize(frame);
const storedOptIn = ref<boolean | null>(readStoredEffectsOptIn());

function syncStoredOptIn(e: StorageEvent): void {
  if (!e.key || e.key === HOLIDAY_EFFECTS_OPT_IN_KEY) {
    storedOptIn.value = readStoredEffectsOptIn();
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') window.addEventListener('storage', syncStoredOptIn);
});
onBeforeUnmount(() => {
  if (typeof window !== 'undefined') window.removeEventListener('storage', syncStoredOptIn);
});

const effectEnabled = computed(() => {
  if (props.preview) return true;
  if (storedOptIn.value !== null) return storedOptIn.value;
  // Полноэкранный падающий снег отключён по умолчанию: включается только если
  // пользователь явно сохранил личные предпочтения праздника (mode === 'festive')
  // или включил opt-in через localStorage.
  const state = holidayState.value;
  if (state) return state.preferences?.mode === 'festive';
  return true;
});

const visible = computed(() => (
  !reduced.value
  && effectEnabled.value
  && props.preferences.mode === 'festive'
  && props.theme.effect !== 'none'
));
const particles = computed(() => particleStyles(width.value, height.value, props.theme.effect, props.preferences));
const drifts = computed(() => visible.value && props.theme.effect === 'snow' && props.preferences.drifts);
const shaking = ref(false);

// Перетаскивание и изменение ширины уже обрабатывают сами панели.
// Только наблюдаем за движением, не перехватывая указатель у приложения.
watchEffect((cleanup) => {
  if (!drifts.value || props.preview || !props.preferences.shake || typeof window === 'undefined') return;
  const events = new AbortController();
  const options = { capture: true, passive: true, signal: events.signal };
  let drag: { pointerId: number; target: Element; box: DOMRect } | undefined;
  let timeout: ReturnType<typeof setTimeout>;
  function down(event: PointerEvent) {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const target = event.target.closest('.panel-resize-handle, [role="dialog"], aside.fixed');
    if (target) drag = { pointerId: event.pointerId, target, box: target.getBoundingClientRect() };
  }
  function move(event: PointerEvent) {
    if (!drag || drag.pointerId !== event.pointerId || !(event.buttons & 1)) return;
    // Выделение текста и перемещение ползунка не сдвигают окно.
    const { box, target } = drag;
    const rect = target.getBoundingClientRect();
    if (Math.hypot(rect.left - box.left, rect.top - box.top, rect.width - box.width) < 6) return;
    drag = undefined;
    shaking.value = true;
    clearTimeout(timeout);
    timeout = setTimeout(() => { shaking.value = false; }, 550);
  }
  function end() { drag = undefined; }
  window.addEventListener('pointerdown', down, options);
  window.addEventListener('pointermove', move, options);
  window.addEventListener('pointerup', end, options);
  window.addEventListener('pointercancel', end, options);
  cleanup(() => {
    events.abort();
    clearTimeout(timeout);
    shaking.value = false;
  });
});
</script>

<template>
  <Teleport to="body" :disabled="preview">
    <div
      v-if="visible" ref="frame" aria-hidden="true"
      class="holiday-scene" :class="{ 'holiday-preview': preview, 'holiday-drifts': drifts, 'holiday-shake': shaking }"
      :style="{ '--holiday-color': theme.color }"
    >
      <span v-for="(style, i) in particles" :key="i" :style="style">
        <i :class="theme.effect">
          <svg v-if="theme.effect === 'snow' && i % 3 === 0" width="1em" height="1em" viewBox="-10 -10 20 20" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
            <path v-for="n in 6" :key="n" :transform="`rotate(${n * 60})`" d="M0 0V-9M-2.5 -6.8L0 -4.5L2.5 -6.8" />
          </svg>
          <template v-else-if="theme.effect === 'symbol'">{{ theme.icon }}</template>
          <template v-else-if="theme.effect === 'stars'">✦</template>
        </i>
      </span>
    </div>
  </Teleport>
</template>

<style scoped>
.holiday-scene {
  position: fixed;
  inset: 0;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
  z-index: var(--z-ambient, 45);
}
.holiday-preview { position: absolute; z-index: 1; border-radius: inherit; }
.holiday-scene span {
  position: absolute;
  top: -24px;
  animation: fall linear infinite;
}
.holiday-scene i {
  display: block;
  line-height: 1;
  font-style: normal;
  color: var(--holiday-color);
  animation: sway 2.8s ease-in-out infinite alternate;
  animation-delay: inherit;
}
.holiday-scene i.snow { color: #76b2d8; }
.dark .holiday-scene i.snow { color: #def6ff; }
.holiday-scene i.snow svg { filter: drop-shadow(0 1px 2px #c2ebff99); }
.holiday-scene span:nth-child(4n) i { animation-duration: 4.2s; }
.holiday-scene span:nth-child(3n) i { animation-duration: 3.5s; }
.snow:empty {
  width: .32em; height: .32em; border-radius: 50%;
  background: #d3ecff; box-shadow: inset 0 0 2px #69a6d9;
}
.petals {
  width: .62em; height: 1em;
  border-radius: 85% 20% 85% 20%;
  background: linear-gradient(150deg, currentColor 20%, color-mix(in srgb, currentColor 25%, white));
}
.confetti { background: currentColor; width: .38em; height: .78em; border-radius: 1px; }
span:nth-child(3n) .confetti { color: #ffa502; }
span:nth-child(3n + 1) .confetti { color: #1cb998; }
@keyframes fall { to { transform: translate3d(var(--wind), var(--fall), 0); } }
@keyframes sway { to { transform: translateX(var(--sway)) rotate(var(--spin)); } }
@media print, (prefers-reduced-motion: reduce) { .holiday-scene { display: none; } }
</style>

<style>
/* Псевдоэлемент исчезает вместе со сценой. Предпросмотр остаётся внутри
   редактора и не затрагивает остальные окна на странице. */
@media screen and (prefers-reduced-motion: no-preference) {
  body:has(.holiday-editor) > .holiday-scene:not(.holiday-preview) { display: none; }
  .holiday-drifts::after,
  body:not(:has(.holiday-editor)):has(> .holiday-drifts:not(.holiday-preview)) :where([role="dialog"], aside.fixed)::before {
    content: "";
    position: absolute;
    pointer-events: none;
    left: 0; right: 0; top: 0; height: 9px;
    z-index: 1;
    background:
      radial-gradient(ellipse 53% 100% at top, #f8fdff 52%, #d2ebfb 85%, transparent 100%) 0 0 / 167px 95% repeat-x,
      radial-gradient(ellipse 55% 100% at top, #e4f4ff 75%, #b6daf7 92%, transparent 100%) 40px 0 / 113px 72% repeat-x,
      linear-gradient(#ebfaff, transparent 90%);
    transform-origin: top;
    animation: holiday-accumulate 16s ease-out both;
  }
  .holiday-drifts::after { top: 100%; rotate: 180deg; }
  .holiday-preview.holiday-drifts::after { animation-duration: 2s; }
  .holiday-shake::after,
  body:has(> .holiday-drifts.holiday-shake) :where([role="dialog"], aside.fixed)::before {
    animation: holiday-release .5s ease-in forwards;
  }
}
@keyframes holiday-accumulate { from { transform: scaleY(.18); } to { transform: scaleY(1); } }
@keyframes holiday-release { to { opacity: 0; translate: 0 24px; } }
</style>
