<script setup lang="ts">
// Значок проекта в списках и переключателе (GitLab #372): логотип, если загружен
// и открылся, иначе цветной значок с первой буквой или цветная точка.
import { computed, ref, watch } from 'vue';
import { avatarColor, boardBadge } from './board-avatars';

const props = withDefaults(defineProps<{
  name: string;
  logoUrl?: string | null;
  /** letter — квадрат 20×20 с буквой; dot — точка 8×8; tiny — 16×16 без заглушки. */
  variant?: 'letter' | 'dot' | 'tiny';
  imgClass?: string;
  fallbackClass?: string;
}>(), { logoUrl: null, variant: 'letter', imgClass: '', fallbackClass: '' });

const broken = ref(false);
watch(() => props.logoUrl, () => { broken.value = false; });

const src = computed(() => (props.logoUrl && !broken.value ? props.logoUrl : null));
const defaultImgClass = computed(() => (
  props.variant === 'tiny'
    ? 'size-4 shrink-0 rounded object-cover'
    : props.variant === 'dot'
      ? 'size-5 shrink-0 rounded object-contain'
      : 'size-5 shrink-0 rounded-md object-cover'
));
</script>

<template>
  <img
    v-if="src"
    :src="src"
    alt=""
    data-test="logo-img"
    :class="[defaultImgClass, imgClass]"
    @error="broken = true"
  />
  <span
    v-else-if="variant === 'letter'"
    class="grid size-5 shrink-0 place-items-center rounded-md text-xs font-semibold leading-none text-white"
    :class="fallbackClass"
    :style="{ backgroundColor: avatarColor(name) }"
    aria-hidden="true"
    data-test="logo-badge"
  >{{ boardBadge(name).slice(0, 1) }}</span>
  <span
    v-else-if="variant === 'dot'"
    class="size-2 shrink-0 rounded-full"
    :class="fallbackClass"
    :style="{ backgroundColor: avatarColor(name) }"
    aria-hidden="true"
    data-test="logo-dot"
  />
</template>
