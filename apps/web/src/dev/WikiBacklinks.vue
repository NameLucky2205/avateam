<script setup lang="ts">
// Обратные ссылки статьи вики: какие доступные статьи ссылаются на эту страницу (GitLab #306).
import { ref, watch } from 'vue';
import { kbApi, type KbSpace, type WikiBacklink } from '../api/kb';
import { Button } from '@/components/ui/button';
import { FileText, FolderOpen, Link2 } from '@/components/icons';
import { t } from '@/i18n';

const props = withDefaults(defineProps<{
  pageId: number;
  space?: KbSpace;
}>(), { space: 'wiki' });

const emit = defineEmits<{
  open: [id: number, space: KbSpace];
}>();

const backlinks = ref<WikiBacklink[]>([]);
const loading = ref(false);
const loadError = ref<string | null>(null);

async function load(pageId: number): Promise<void> {
  loading.value = true;
  loadError.value = null;
  try {
    const list = await kbApi.pageBacklinks(pageId);
    // Пока шёл ответ, открыли другую страницу — чужие ссылки не показываем.
    if (pageId === props.pageId) backlinks.value = list;
  } catch (e) {
    if (pageId === props.pageId) {
      loadError.value = e instanceof Error && e.message ? e.message : t('Не удалось загрузить ссылки');
    }
  } finally {
    if (pageId === props.pageId) loading.value = false;
  }
}

watch(() => props.pageId, (pageId) => {
  backlinks.value = [];
  void load(pageId);
}, { immediate: true });
</script>

<template>
  <section
    v-if="loadError || backlinks.length > 0"
    class="mt-2 shrink-0 rounded-lg border border-border px-3 py-2 text-sm"
    data-test="wiki-backlinks"
  >
    <div class="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
      <Link2 class="size-3.5 shrink-0" aria-hidden="true" />
      <span>{{ t('Ссылаются на эту страницу') }}</span>
      <span v-if="backlinks.length" class="rounded-full bg-muted px-1.5 text-foreground">{{ backlinks.length }}</span>
    </div>

    <p v-if="loadError" class="text-xs text-destructive" role="alert">
      {{ loadError }}
      <Button
        type="button"
        variant="link"
        size="xs"
        class="h-auto border-0 p-0 text-xs font-normal text-destructive underline"
        @click="load(pageId)"
      >{{ t('Повторить') }}</Button>
    </p>

    <ul v-else class="flex flex-wrap gap-1.5" data-test="wiki-backlinks-list">
      <li v-for="item in backlinks" :key="`${item.space}-${item.pageId}`">
        <Button
          type="button"
          variant="outline"
          size="xs"
          class="h-auto max-w-full justify-start gap-1.5 rounded-md border-border bg-background px-2 py-1 text-left text-xs font-normal shadow-none hover:border-border hover:bg-muted motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :data-backlink-id="item.pageId"
          @click="emit('open', item.pageId, item.space)"
        >
          <component
            :is="item.kind === 'folder' ? FolderOpen : FileText"
            class="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span class="truncate font-medium text-foreground">{{ item.title }}</span>
          <span
            v-if="item.space !== space"
            class="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground"
          >{{ item.space === 'helpdesk' ? t('Поддержка') : t('Компания') }}</span>
        </Button>
      </li>
    </ul>
  </section>
</template>
