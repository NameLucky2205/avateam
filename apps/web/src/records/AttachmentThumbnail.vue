<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Paperclip } from '@/components/icons';
import { api, type RecordAttachment } from '../api';
import { previewKind } from './attachment-browser';

const props = defineProps<{ attachment: RecordAttachment }>();
const host = ref<HTMLElement | null>(null);
const imageUrl = ref('');
let observer: IntersectionObserver | null = null;
let generation = 0;
let visible = false;

function clear(): void {
  generation++;
  if (imageUrl.value) URL.revokeObjectURL(imageUrl.value);
  imageUrl.value = '';
}
async function load(): Promise<void> {
  clear();
  const attachment = props.attachment;
  if (!visible || !attachment.hasContent || previewKind(attachment) !== 'image' || attachment.size > 20 * 1024 * 1024) return;
  const request = generation;
  try {
    const blob = await api.downloadAttachment(attachment.id, attachment.version);
    if (request !== generation || blob.size > 20 * 1024 * 1024) return;
    imageUrl.value = URL.createObjectURL(blob);
  } catch {
    // Миниатюра необязательна: имя и явная кнопка просмотра остаются доступны.
  }
}
watch(() => [props.attachment.id, props.attachment.version], () => { void load(); });
onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') { visible = true; void load(); return; }
  observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    visible = true;
    observer?.disconnect();
    void load();
  }, { rootMargin: '80px' });
  if (host.value) observer.observe(host.value);
});
onBeforeUnmount(() => { observer?.disconnect(); clear(); });
</script>

<template>
  <span ref="host" class="grid size-12 shrink-0 place-items-center overflow-hidden rounded-md bg-primary/10 text-primary">
    <img v-if="imageUrl" :src="imageUrl" alt="" class="size-full object-cover" loading="lazy" />
    <Paperclip v-else class="size-4" />
  </span>
</template>
