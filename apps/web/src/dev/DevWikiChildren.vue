<script setup lang="ts">
// Содержимое папки (или корня вики, или подстраницы статьи): плитки вложенных
// узлов в порядке дерева. У папки — сколько в ней всего лежит.
import { computed } from 'vue';
import type { WikiPageMeta } from '../api';
import { descendantIds, sortWikiSiblings } from './wiki-tree';
import { Button } from '@/components/ui/button';
import { FileText, Folder } from '@/components/icons';
import { t, tp } from '@/i18n';

const props = defineProps<{
  pages: WikiPageMeta[];
  parentId: number | null;
  empty: string;
}>();
const emit = defineEmits<{ (e: 'open', id: number): void }>();

const items = computed(() => sortWikiSiblings(props.pages.filter((p) => p.parentId === props.parentId)));

function sizeOf(p: WikiPageMeta): string {
  const n = descendantIds(props.pages, p.id).size;
  return n === 0 ? t('пусто') : `${n} ${tp(n, ['элемент', 'элемента', 'элементов'], ['item', 'items'])}`;
}
</script>

<template>
  <p v-if="items.length === 0" class="text-sm text-muted-foreground">{{ empty }}</p>
  <div v-else class="grid gap-1.5 sm:grid-cols-2">
    <Button
      v-for="p in items"
      :key="p.id"
      type="button"
      variant="outline"
      size="default"
      class="h-auto w-full min-w-0 justify-start gap-2 rounded-lg border-border bg-transparent px-3 py-2 text-left text-sm font-normal shadow-none hover:border-border hover:bg-muted motion-safe:active:translate-y-0"
      @click="emit('open', p.id)"
    >
      <component
        :is="p.kind === 'folder' ? Folder : FileText"
        class="size-4 shrink-0"
        :class="p.kind === 'folder' ? 'text-status-warning-icon' : 'opacity-60'"
      />
      <span class="min-w-0 flex-1 truncate">{{ p.title }}</span>
      <span v-if="p.kind === 'folder'" class="shrink-0 text-xs text-muted-foreground">{{ sizeOf(p) }}</span>
    </Button>
  </div>
</template>
