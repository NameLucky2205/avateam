<script setup lang="ts">
// Доли готовности релиза по проектам (GitLab #386): доска релиза и «Релизы».
import type { ProductRelease } from '../api/dev-product-releases';
import { Progress } from '@/components/ui/progress';
import { doneText, shareName } from './product-release';

defineProps<{ release: ProductRelease }>();
</script>

<template>
  <ul class="grid gap-2" aria-label="Готовность по проектам" data-test="release-shares">
    <li v-for="share in release.projects" :key="share.projectId ?? 'other'" :data-test="`release-share-${share.projectId ?? 'other'}`">
      <div class="flex items-baseline justify-between gap-2 text-xs">
        <span class="min-w-0 truncate" :title="shareName(share)">{{ shareName(share) }}</span>
        <span class="shrink-0 tabular-nums text-muted-foreground">{{ doneText(share) }}</span>
      </div>
      <Progress class="mt-1 h-1.5 bg-foreground/10" :model-value="share.percent" :aria-label="`${shareName(share)}: готово ${share.percent}%`" />
    </li>
  </ul>
</template>
