<script setup lang="ts">
// Значок узла вики: своя иконка, а если её нет — привычный лист или папка.
import { computed, onMounted, ref, watch } from 'vue';
import type { WikiIcon, WikiKind } from '../api';
import { cachedIconUrl, iconLetter, loadIconUrl } from './wiki-icon';
import { FileText, Folder, FolderOpen } from '@/components/icons';

const props = withDefaults(defineProps<{
  icon: WikiIcon | null;
  kind: WikiKind;
  title: string;
  /** Раскрытая папка рисуется открытой — как и раньше, когда иконок не было. */
  expanded?: boolean;
  size?: 'sm' | 'md';
}>(), { expanded: false, size: 'sm' });

const box = computed(() => (props.size === 'md' ? 'size-6 text-lg' : 'size-4 text-sm'));
const imageUrl = ref<string | null>(null);

async function pull(): Promise<void> {
  if (props.icon?.kind !== 'image') { imageUrl.value = null; return; }
  imageUrl.value = cachedIconUrl(props.icon.key) ?? await loadIconUrl(props.icon.key);
}
onMounted(pull);
watch(() => props.icon, pull);
</script>

<template>
  <span
    v-if="icon?.kind === 'emoji'"
    class="grid shrink-0 place-items-center leading-none"
    :class="box"
  >{{ icon.char }}</span>

  <span
    v-else-if="icon?.kind === 'color'"
    class="grid shrink-0 place-items-center rounded font-semibold text-white"
    :class="box"
    :style="{ backgroundColor: icon.hex, fontSize: size === 'md' ? '0.75rem' : '0.625rem' }"
  >{{ iconLetter(title) }}</span>

  <img
    v-else-if="icon?.kind === 'image' && imageUrl"
    :src="imageUrl"
    alt=""
    class="shrink-0 rounded object-cover"
    :class="size === 'md' ? 'size-6' : 'size-4'"
  />

  <component
    v-else
    :is="kind === 'folder' ? (expanded ? FolderOpen : Folder) : FileText"
    class="shrink-0"
    :class="[size === 'md' ? 'size-5' : 'size-4', kind === 'folder' ? 'text-status-warning-icon' : 'opacity-60']"
  />
</template>
