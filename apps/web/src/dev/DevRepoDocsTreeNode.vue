<script setup lang="ts">
// Рекурсивный узел дерева документации из репозитория (только чтение, GitLab #435).
import { ref } from 'vue';
import type { RepoDocTreeNode } from '../api/dev-repo-docs';
import { Button } from '@/components/ui/button';
import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen } from '@/components/icons';

defineOptions({ name: 'DevRepoDocsTreeNode' });

defineProps<{
  nodes: readonly RepoDocTreeNode[];
  selectedFileId: number | null;
  depth?: number;
}>();

const emit = defineEmits<{
  (e: 'select', fileId: number): void;
}>();

const collapsed = ref<Set<string>>(new Set());

function isOpen(path: string): boolean {
  return !collapsed.value.has(path);
}

function toggleDir(path: string): void {
  const next = new Set(collapsed.value);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  collapsed.value = next;
}
</script>

<template>
  <ul class="space-y-0.5 text-xs">
    <li v-for="node in nodes" :key="node.path">
      <template v-if="node.kind === 'dir'">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          class="h-auto min-h-7 w-full justify-start gap-1.5 rounded-md border-0 px-2 py-1 text-left text-xs font-medium text-foreground hover:bg-muted focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :style="{ paddingLeft: `${(depth ?? 0) * 12 + 8}px` }"
          :aria-expanded="isOpen(node.path)"
          @click="toggleDir(node.path)"
        >
          <ChevronDown v-if="isOpen(node.path)" class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <ChevronRight v-else class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <FolderOpen v-if="isOpen(node.path)" class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <Folder v-else class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="min-w-0 flex-1 truncate">{{ node.name }}</span>
        </Button>
        <DevRepoDocsTreeNode
          v-if="isOpen(node.path) && node.children?.length"
          :nodes="node.children"
          :selected-file-id="selectedFileId"
          :depth="(depth ?? 0) + 1"
          @select="emit('select', $event)"
        />
      </template>
      <Button
        v-else-if="node.fileId != null"
        type="button"
        variant="ghost"
        size="xs"
        class="h-auto min-h-7 w-full justify-start gap-1.5 rounded-md border-0 px-2 py-1 text-left text-xs focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :class="selectedFileId === node.fileId ? 'bg-primary/10 font-medium text-primary hover:bg-primary/15' : 'font-normal text-foreground hover:bg-muted'"
        :style="{ paddingLeft: `${(depth ?? 0) * 12 + 20}px` }"
        :data-test="`repo-doc-file-${node.fileId}`"
        @click="emit('select', node.fileId)"
      >
        <FileText class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span class="min-w-0 flex-1 truncate" :title="node.path">{{ node.title || node.name }}</span>
      </Button>
    </li>
  </ul>
</template>
