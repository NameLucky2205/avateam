<script setup lang="ts">
// Правая колонка вики проекта (GitLab #398, Figma 461:6210):
//   1. «На странице» — интерактивное оглавление по заголовкам;
//   2. «Связано» — ссылки на релиз, версию на тесте и связанные страницы;
//   3. «Сюда ссылаются» — обратные ссылки (WikiBacklinks).
import type { KbSpace, WikiReleaseRelatedLink } from '../api/kb';
import type { WikiHeadingItem } from './wiki-toc';
import { Button } from '@/components/ui/button';
import WikiBacklinks from './WikiBacklinks.vue';
import { t } from '@/i18n';

const props = withDefaults(defineProps<{
  headings: WikiHeadingItem[];
  activeHeadingId?: string | null;
  related?: WikiReleaseRelatedLink[];
  pageId?: number | null;
  space?: KbSpace;
}>(), {
  activeHeadingId: null,
  related: () => [],
  pageId: null,
  space: 'wiki',
});

const emit = defineEmits<{
  'jump-heading': [item: WikiHeadingItem];
  'open-backlink': [id: number, space: KbSpace];
  'open-release': [boardId: number];
  'open-version': [productId: number | null];
  'open-record': [recordId: number];
}>();

function isRelatedClickable(item: WikiReleaseRelatedLink): boolean {
  if (item.kind === 'release') return item.boardId != null;
  if (item.kind === 'version') return true;
  if (item.kind === 'record') return item.recordId != null;
  if (item.kind === 'wiki') return item.pageId != null;
  return false;
}

function onRelatedClick(item: WikiReleaseRelatedLink): void {
  if (item.kind === 'release' && item.boardId != null) emit('open-release', item.boardId);
  else if (item.kind === 'version') emit('open-version', item.productId ?? null);
  else if (item.kind === 'record' && item.recordId != null) emit('open-record', item.recordId);
  else if (item.kind === 'wiki' && item.pageId != null) emit('open-backlink', item.pageId, props.space);
}
</script>

<template>
  <aside
    class="flex w-full shrink-0 flex-col gap-3 overflow-y-auto xl:w-64"
    :aria-label="t('Навигация по странице вики')"
    data-test="wiki-right-rail"
  >
    <!-- 1. На странице (оглавление) -->
    <section
      v-if="props.headings.length"
      class="overflow-hidden rounded-xl border border-border bg-card"
      data-test="wiki-toc"
    >
      <div class="bg-muted/50 px-3.5 py-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {{ t('На странице') }}
      </div>
      <nav class="flex flex-col gap-1 px-3 py-2.5 text-sm" :aria-label="t('Оглавление статьи')">
        <Button
          v-for="h in props.headings"
          :key="h.id"
          type="button"
          variant="ghost"
          size="xs"
          class="block h-auto w-full rounded border-0 px-1.5 py-1 text-left text-xs leading-snug whitespace-normal [overflow-wrap:anywhere] hover:bg-muted hover:text-foreground motion-safe:active:translate-y-0"
          :class="[
            h.level === 3 ? 'pl-4' : h.level === 2 ? 'pl-2' : '',
            props.activeHeadingId === h.id ? 'font-medium text-foreground' : 'font-normal text-muted-foreground',
          ]"
          :data-test="`wiki-toc-item-${h.index}`"
          @click="emit('jump-heading', h)"
        >{{ h.text }}</Button>
      </nav>
    </section>

    <!-- 2. Связано -->
    <section
      v-if="props.related.length"
      class="overflow-hidden rounded-xl border border-border bg-card"
      data-test="wiki-related"
    >
      <div class="bg-muted/50 px-3.5 py-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {{ t('Связано') }}
      </div>
      <div>
        <template v-for="(item, idx) in props.related" :key="`${item.kind}-${idx}`">
          <Button
            v-if="isRelatedClickable(item)"
            type="button"
            variant="ghost"
            size="sm"
            class="flex h-auto w-full flex-col items-start justify-start gap-0.5 whitespace-normal rounded-none border-0 border-t border-border px-3.5 py-2.5 text-left text-xs font-normal first:border-t-0 hover:bg-muted/40 active:bg-muted/60 focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
            @click="onRelatedClick(item)"
          >
            <span class="font-medium text-foreground">{{ item.title }}</span>
            <span class="text-muted-foreground">{{ item.subtitle }}</span>
          </Button>
          <div
            v-else
            class="flex w-full flex-col gap-0.5 border-t border-border px-3.5 py-2.5 text-left text-xs first:border-t-0"
          >
            <span class="font-medium text-foreground">{{ item.title }}</span>
            <span class="text-muted-foreground">{{ item.subtitle }}</span>
          </div>
        </template>
      </div>
    </section>

    <!-- 3. Сюда ссылаются -->
    <WikiBacklinks
      v-if="props.pageId != null"
      :page-id="props.pageId"
      :space="props.space"
      @open="(id, sp) => emit('open-backlink', id, sp)"
    />
  </aside>
</template>
