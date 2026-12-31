<script setup lang="ts">
// Выбор иконки статьи: эмодзи, цвет или своя картинка.
//
// Картинку грузим через тот же приёмник, что и картинки в тексте статьи
// (dev_wiki_images): отдельное хранилище ради иконок завело бы вторую правду о
// том, где лежат файлы страницы.
import { ref } from 'vue';
import { api, type WikiIcon } from '../api';
import { WIKI_EMOJI, ICON_COLORS } from './wiki-icon';
import { Button } from '@/components/ui/button';
import {
  Popover, PopoverTrigger, PopoverContent,
} from '@/components/ui/popover';
import { Loader2, ImagePlus, Eraser } from '@/components/icons';
import { toast } from '@/components/ui/sonner';
import { t } from '@/i18n';

const props = defineProps<{ pageId: number; icon: WikiIcon | null }>();
const emit = defineEmits<{ (e: 'change', icon: WikiIcon | null): void }>();

const open = ref(false);
const uploading = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

function pick(icon: WikiIcon | null): void {
  open.value = false;
  emit('change', icon);
}

async function uploadIcon(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  uploading.value = true;
  try {
    const up = await api.boards.uploadWikiImage(props.pageId, file);
    pick({ kind: 'image', key: up.key });
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t('Не удалось загрузить картинку'));
  } finally {
    uploading.value = false;
  }
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        class="size-auto min-h-6 min-w-6 rounded border-0 p-0.5 transition-colors hover:bg-muted motion-safe:active:translate-y-0"
        :title="t('Иконка статьи')"
        :aria-label="t('Изменить иконку статьи')"
      >
        <slot />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" class="w-72 p-3">
      <p class="mb-1.5 text-xs font-medium text-muted-foreground">{{ t('Значок') }}</p>
      <div class="grid grid-cols-8 gap-1">
        <Button
          v-for="e in WIKI_EMOJI"
          :key="e.char"
          type="button"
          variant="ghost"
          size="icon-xs"
          class="rounded border-0 text-base font-normal hover:bg-muted motion-safe:active:translate-y-0"
          :title="t(e.name)"
          :aria-label="t(e.name)"
          @click="pick({ kind: 'emoji', char: e.char })"
        >{{ e.char }}</Button>
      </div>

      <p class="mb-1.5 mt-3 text-xs font-medium text-muted-foreground">{{ t('Цвет') }}</p>
      <div class="flex flex-wrap gap-1.5">
        <Button
          v-for="hex in ICON_COLORS"
          :key="hex"
          type="button"
          variant="ghost"
          size="icon-xs"
          class="size-6 rounded border-0 p-0 ring-offset-1 hover:bg-transparent hover:ring-2 hover:ring-primary active:bg-transparent motion-safe:active:translate-y-0"
          :style="{ backgroundColor: hex }"
          :title="hex"
          :aria-label="t('Цвет иконки {v0}', { v0: hex })"
          @click="pick({ kind: 'color', hex })"
        />
      </div>

      <div class="mt-3 flex items-center gap-2 border-t border-border pt-3">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          class="h-auto gap-1.5 rounded border-0 px-2 py-1 text-xs font-normal text-primary hover:bg-muted disabled:opacity-50 [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :disabled="uploading"
          @click="fileInput?.click()"
        >
          <Loader2 v-if="uploading" class="size-3.5 animate-spin" />
          <ImagePlus v-else class="size-3.5" /> {{ t('Своя картинка') }} </Button>
        <Button
          v-if="icon"
          type="button"
          variant="ghost"
          size="xs"
          class="ml-auto h-auto gap-1.5 rounded border-0 px-2 py-1 text-xs font-normal text-muted-foreground hover:bg-muted [&_svg:not(.v5b-glass-icon)]:size-3.5"
          @click="pick(null)"
        >
          <Eraser class="size-3.5" /> {{ t('Убрать') }} </Button>
      </div>
      <input ref="fileInput" type="file" accept="image/*" class="hidden" @change="uploadIcon" />
    </PopoverContent>
  </Popover>
</template>
