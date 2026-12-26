<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue';
import { DEFAULT_AVATAR_CROP, clampAvatarCrop, getAvatarCropRect, type AvatarCrop } from '@avateam/shared';
import { Button } from '@/components/ui/button';
import { t } from '@/i18n';

const props = defineProps<{ src: string; disabled?: boolean }>();
const emit = defineEmits<{ change: [crop: AvatarCrop]; ready: [value: boolean]; error: [message: string] }>();
const frame = ref<HTMLDivElement | null>(null);
const image = ref<HTMLImageElement | null>(null);
const dimensions = ref<{ width: number; height: number } | null>(null);
const crop = ref<AvatarCrop>({ ...DEFAULT_AVATAR_CROP });
const error = ref('');
const instructionsId = useId();
const scaleId = useId();
let mounted = true;
let drag: { pointerId: number; x: number; y: number; crop: AvatarCrop } | null = null;
const ready = computed(() => dimensions.value != null && !error.value);
const rect = computed(() => dimensions.value ? getAvatarCropRect(dimensions.value.width, dimensions.value.height, crop.value) : null);
const imageStyle = computed(() => {
  const d = dimensions.value; const r = rect.value;
  if (!d || !r) return { visibility: 'hidden' as const };
  return { width: `${d.width / r.width * 100}%`, height: `${d.height / r.height * 100}%`,
    left: `${-r.left / r.width * 100}%`, top: `${-r.top / r.height * 100}%` };
});
function reset() {
  dimensions.value = null; crop.value = { ...DEFAULT_AVATAR_CROP }; error.value = ''; drag = null;
  emit('ready', false); emit('error', '');
}
watch(() => props.src, reset, { immediate: true, flush: 'sync' });
watch(() => props.disabled, (value) => { if (value) drag = null; });
function currentImage(event: Event): HTMLImageElement | null {
  const target = event.target;
  return mounted && target === image.value && target instanceof HTMLImageElement && target.getAttribute('src') === props.src ? target : null;
}
function failed(message: string) { dimensions.value = null; error.value = message; emit('ready', false); emit('error', message); }
function loaded(event: Event) {
  const img = currentImage(event); if (!img) return;
  const width = img.naturalWidth; const height = img.naturalHeight;
  if (!width || !height) { failed(t('Не удалось прочитать изображение. Выберите другое фото.')); return; }
  if (width * height > 25_000_000) { failed(t('В изображении больше 25 миллионов пикселей. Выберите фото меньшего разрешения.')); return; }
  dimensions.value = { width, height }; crop.value = clampAvatarCrop(width, height, { ...DEFAULT_AVATAR_CROP });
  error.value = ''; emit('error', ''); emit('change', { ...crop.value }); emit('ready', true);
}
function loadFailed(event: Event) { if (currentImage(event)) failed(t('Не удалось открыть изображение. Выберите другое фото.')); }
function update(next: AvatarCrop) {
  const d = dimensions.value; if (!d || props.disabled) return;
  crop.value = clampAvatarCrop(d.width, d.height, next); emit('change', { ...crop.value });
}
function frameWidth() { return frame.value?.getBoundingClientRect().width || 256; }
function pan(start: AvatarCrop, dx: number, dy: number) {
  const d = dimensions.value; if (!d) return;
  const r = getAvatarCropRect(d.width, d.height, start);
  update({ ...start, centerX: start.centerX - dx * r.width / (frameWidth() * d.width), centerY: start.centerY - dy * r.height / (frameWidth() * d.height) });
}
function pointerDown(event: PointerEvent) {
  if (!ready.value || props.disabled || (event.pointerType === 'mouse' && event.button !== 0) || event.isPrimary === false) return;
  event.preventDefault(); frame.value?.focus();
  drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, crop: { ...crop.value } };
  try { frame.value?.setPointerCapture(event.pointerId); } catch { /* До кадра мог дойти pointerup раньше установки захвата. */ }
}
function pointerMove(event: PointerEvent) {
  if (!drag || drag.pointerId !== event.pointerId || props.disabled) return;
  event.preventDefault(); pan(drag.crop, event.clientX - drag.x, event.clientY - drag.y);
  drag = { ...drag, x: event.clientX, y: event.clientY, crop: { ...crop.value } };
}
function pointerEnd(event: PointerEvent) {
  if (drag?.pointerId !== event.pointerId) return;
  drag = null;
  try { frame.value?.releasePointerCapture(event.pointerId); } catch { /* Захват мог снять браузер при отмене жеста. */ }
}
function keydown(event: KeyboardEvent) {
  if (!ready.value || props.disabled) return;
  const step = event.shiftKey ? 24 : 8;
  const delta: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  const move = delta[event.key]; if (!move) return;
  event.preventDefault(); pan(crop.value, move[0], move[1]);
}
function zoom(event: Event) { update({ ...crop.value, zoom: Number((event.target as HTMLInputElement).value) }); }
function center() { update({ ...crop.value, centerX: .5, centerY: .5 }); }
onBeforeUnmount(() => { mounted = false; drag = null; });
</script>

<template>
  <div class="space-y-3" :aria-busy="!ready && !error">
    <p :id="instructionsId" class="text-xs text-muted-foreground">{{ t('Перетащите фото мышью или пальцем. Для точного сдвига выберите область фото и используйте стрелки клавиатуры.') }}</p>
    <!-- Только область сдвига принимает стрелки: остальная карточка сохраняет обычную навигацию. -->
    <div ref="frame" role="application" :aria-roledescription="t('Редактор кадра')" :aria-label="t('Область кадрирования фото')" :aria-describedby="instructionsId" :aria-disabled="disabled || !ready" tabindex="0"
      class="relative mx-auto aspect-square w-full max-w-64 touch-none overflow-hidden rounded-full border border-border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring"
      :class="ready && !disabled ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'"
      @pointerdown="pointerDown" @pointermove="pointerMove" @pointerup="pointerEnd" @pointercancel="pointerEnd" @lostpointercapture="pointerEnd" @keydown="keydown">
      <img :key="src" ref="image" :src="src" :alt="t('Кадр нового фото')" draggable="false" class="pointer-events-none absolute max-w-none select-none" :style="imageStyle" @load="loaded" @error="loadFailed" />
      <span v-if="!ready && !error" class="absolute inset-0 grid place-items-center px-4 text-center text-xs text-muted-foreground" role="status">{{ t('Открываем изображение…') }}</span>
      <span v-if="error" class="absolute inset-0 grid place-items-center px-5 text-center text-xs text-muted-foreground">{{ t('Изображение не открыто') }}</span>
    </div>
    <div class="flex items-center justify-between gap-3">
      <label :for="scaleId" class="text-xs font-medium">{{ t('Масштаб') }} <span class="tabular-nums text-muted-foreground">{{ Math.round(crop.zoom * 100) }}%</span></label>
      <Button type="button" variant="ghost" size="sm" :disabled="disabled || !ready" @click="center">{{ t('По центру') }}</Button>
    </div>
    <input :id="scaleId" type="range" min="1" max="4" step="0.01" :value="crop.zoom" :disabled="disabled || !ready" :aria-label="t('Масштаб фото')" :aria-valuetext="`${Math.round(crop.zoom * 100)}%`" class="w-full accent-primary" @input="zoom" />
    <p v-if="error" class="text-sm text-destructive" role="alert">{{ error }}</p>
    <p v-else-if="ready" class="text-xs text-muted-foreground">{{ t('Сохранится видимая область круга. Если фото уже было обрезано, выберите исходный файл, чтобы показать больше.') }}</p>
  </div>
</template>
