<script setup lang="ts">
// Полноэкранный Справочный центр (#view=help&topic=<slug>):
// дерево разделов слева, статья с пошаговыми инструкциями и последними
// обновлениями по центру, оглавление «На этой странице» справа.

import { computed, onMounted, ref, watch } from 'vue';
import { getLocale } from '@avateam/shared';
import { ArrowRight, ChevronDown, GlassIcon, PanelLeftClose, PanelLeftOpen, Search, X } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Toolbar, ToolbarGroup } from '@/components/ui/toolbar';
import type { ChangelogHistory } from '../api';
import HelpArticleBody from './HelpArticleBody.vue';
import { getHelpArticles, loadHelpChangelog } from './help-catalog';
import { ht } from './help-i18n';
import {
  filterAccessibleHelp,
  groupHelpByCategory,
  recentUpdatesForSection,
  searchHelpArticles,
} from './help-parser';

const props = withDefaults(defineProps<{
  initialTopic?: string | null;
  isSectionOpen: (sectionKey: string) => boolean;
  canOpenScreen?: (screenKey: string) => boolean;
  canOpenKnowledge?: boolean;
  canOpenAi?: boolean;
}>(), {
  initialTopic: null,
  canOpenScreen: undefined,
  canOpenKnowledge: false,
  canOpenAi: false,
});

const emit = defineEmits<{
  (e: 'topic-change', slug: string): void;
  (e: 'open-about'): void;
  (e: 'open-knowledge'): void;
  (e: 'open-ai'): void;
  (e: 'report-bug'): void;
  (e: 'open-screen', screenKey: string): void;
}>();

const locale = computed(() => getLocale());
const accessibleArticles = computed(() =>
  filterAccessibleHelp(getHelpArticles(locale.value), props.isSectionOpen),
);
const categories = computed(() => groupHelpByCategory(accessibleArticles.value, locale.value));

function resolveInitialSlug(topic: string | null | undefined): string {
  if (topic && accessibleArticles.value.some((a) => a.slug === topic)) return topic;
  return accessibleArticles.value.find((a) => a.slug === 'getting-started')?.slug
    ?? accessibleArticles.value[0]?.slug
    ?? 'getting-started';
}

const selectedSlug = ref<string>(resolveInitialSlug(props.initialTopic));
const userPicked = ref(false);
const query = ref('');
const mobileNavOpen = ref(false);
const changelog = ref<ChangelogHistory | null>(null);
const readerRef = ref<HTMLElement | null>(null);

watch(
  () => props.initialTopic,
  (next) => {
    userPicked.value = false;
    if (!next) return;
    if (accessibleArticles.value.some((a) => a.slug === next) && next !== selectedSlug.value) {
      selectedSlug.value = next;
      readerRef.value?.scrollTo({ top: 0 });
    }
  },
);

watch(accessibleArticles, (list) => {
  if (!userPicked.value && props.initialTopic && list.some((a) => a.slug === props.initialTopic)) {
    selectedSlug.value = props.initialTopic;
    return;
  }
  if (!list.some((a) => a.slug === selectedSlug.value)) {
    selectedSlug.value = resolveInitialSlug(null);
  }
});

onMounted(() => {
  void loadHelpChangelog().then((h) => { changelog.value = h; });
});

const activeArticle = computed(() =>
  accessibleArticles.value.find((a) => a.slug === selectedSlug.value) ?? accessibleArticles.value[0],
);

const activeUpdates = computed(() =>
  activeArticle.value
    ? recentUpdatesForSection(changelog.value, activeArticle.value.changelog, 5, locale.value)
    : [],
);

const searchHits = computed(() => searchHelpArticles(accessibleArticles.value, query.value));

/** Первичный экран, доступный пользователю для кнопки «Открыть раздел». */
const primaryNavScreen = computed<string | null>(() => {
  const art = activeArticle.value;
  if (!art) return null;
  const candidate = art.screens.find((s) => {
    if (s === 'shortcuts' || s === 'about' || s === 'trash') return false;
    return props.canOpenScreen ? props.canOpenScreen(s) : true;
  });
  return candidate ?? null;
});

function selectArticle(slug: string): void {
  userPicked.value = true;
  selectedSlug.value = slug;
  query.value = '';
  mobileNavOpen.value = false;
  emit('topic-change', slug);
  readerRef.value?.scrollTo({ top: 0 });
}

function scrollToHeading(id: string): void {
  if (!activeArticle.value) return;
  const el = document.getElementById(`help-page-${activeArticle.value.slug}-${id}`);
  el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background" data-test="help-center-view">
    <!-- Верхняя панель Справочного центра -->
    <Toolbar
      variant="plain"
      :aria-label="ht('Справочный центр Team ERP')"
      class="shrink-0 justify-between border-b border-border bg-surface-card px-4 py-2.5 md:px-5"
    >
      <ToolbarGroup class="min-w-0 gap-2.5">
        <GlassIcon name="circle-question-mark" :size="26" class="shrink-0" />
        <div class="min-w-0">
          <h1 class="truncate text-sm font-semibold text-foreground">
            {{ ht('Справочный центр Team ERP') }}
          </h1>
          <p class="truncate text-xs text-muted-foreground">
            {{ ht('Инструкции по всем разделам, горячие клавиши и обновления') }}
          </p>
        </div>
      </ToolbarGroup>

      <ToolbarGroup align="end" class="gap-1.5">
        <Button
          v-if="primaryNavScreen"
          type="button"
          variant="outline"
          size="xs"
          data-test="help-center-go-section"
          @click="emit('open-screen', primaryNavScreen)"
        >
          {{ ht('Открыть раздел') }}
          <ArrowRight class="size-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-test="help-center-open-about"
          @click="emit('open-about')"
        >
          <GlassIcon name="sparkles" :size="15" />
          {{ ht('Что нового / Версии') }}
        </Button>
      </ToolbarGroup>
    </Toolbar>

    <!-- Трёхколоночная раскладка: дерево разделов | статья | оглавление -->
    <div class="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
      <!-- Левая колонка: на узких экранах (< md) сворачивается в компактную кнопку -->
      <aside
        :aria-label="ht('Навигация по справке')"
        class="flex min-h-0 shrink-0 flex-col border-b border-border bg-sidebar md:w-72 md:border-b-0 md:border-r"
      >
        <div class="flex items-center justify-between gap-2 px-3 py-2 md:hidden">
          <Button
            type="button"
            variant="outline"
            size="xs"
            :aria-expanded="mobileNavOpen"
            aria-controls="help-center-sidebar-panel"
            data-test="help-center-mobile-nav-toggle"
            class="shrink-0 gap-1.5"
            @click="mobileNavOpen = !mobileNavOpen"
          >
            <PanelLeftOpen v-if="!mobileNavOpen" class="size-3.5" />
            <PanelLeftClose v-else class="size-3.5" />
            <span>{{ ht('Разделы справки') }}</span>
            <ChevronDown
              class="size-3.5 transition-transform"
              :class="mobileNavOpen ? 'rotate-180' : ''"
            />
          </Button>
          <span v-if="activeArticle" class="min-w-0 truncate text-xs text-muted-foreground">
            {{ activeArticle.title }}
          </span>
        </div>

        <div
          id="help-center-sidebar-panel"
          class="min-h-0 flex-1 flex-col"
          :class="mobileNavOpen ? 'flex max-h-72 border-t border-border md:max-h-none md:border-t-0' : 'hidden md:flex'"
        >
          <div class="border-b border-border p-3">
            <div class="relative">
              <Search class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                v-model="query"
                type="search"
                :placeholder="ht('Поиск по справке…')"
                :aria-label="ht('Поиск по Справочному центру')"
                data-test="help-center-search"
                class="h-8 pl-8 pr-8 text-xs [&::-webkit-search-cancel-button]:hidden"
              />
              <Button
                v-if="query"
                type="button"
                variant="ghost"
                size="icon-xs"
                :aria-label="ht('Очистить поиск')"
                class="absolute right-1 top-1/2 size-6 -translate-y-1/2 text-muted-foreground hover:text-foreground motion-safe:active:-translate-y-1/2 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                @click="query = ''"
              >
                <X class="size-3.5" />
              </Button>
            </div>
          </div>

          <nav :aria-label="ht('Разделы справки')" class="min-h-0 flex-1 overflow-y-auto p-2.5">
            <!-- Результаты поиска в сайдбаре -->
            <div v-if="query.trim()" class="space-y-1" data-test="help-center-search-results">
              <p class="px-2 pb-1 text-xs font-medium text-muted-foreground">
                {{ ht('Найдено: {count}', { count: searchHits.length }) }}
              </p>
              <p v-if="searchHits.length === 0" class="px-2 py-4 text-center text-xs text-muted-foreground">
                {{ ht('Ничего не найдено') }}
              </p>
              <Button
                v-for="hit in searchHits"
                :key="hit.article.slug"
                type="button"
                variant="ghost"
                size="sm"
                :selected="hit.article.slug === selectedSlug"
                class="h-auto w-full flex-col items-start gap-0.5 whitespace-normal px-2.5 py-2 text-left font-normal"
                @click="selectArticle(hit.article.slug)"
              >
                <span class="flex w-full items-center gap-2">
                  <GlassIcon :name="hit.article.icon" :size="16" class="shrink-0" />
                  <span class="truncate text-xs font-medium text-foreground">{{ hit.article.title }}</span>
                </span>
                <span v-if="hit.matchedHeading" class="pl-6 text-xs text-text-accent">
                  {{ hit.matchedHeading }}
                </span>
              </Button>
            </div>

            <!-- Дерево категорий -->
            <div v-else class="space-y-4">
              <div v-for="group in categories" :key="group.category" class="space-y-0.5">
                <div class="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {{ group.category }}
                </div>
                <Button
                  v-for="art in group.articles"
                  :key="art.slug"
                  type="button"
                  variant="ghost"
                  size="sm"
                  :selected="art.slug === selectedSlug"
                  :data-test="`help-nav-${art.slug}`"
                  class="h-auto w-full justify-start gap-2 px-2.5 py-1.5 text-left text-xs font-normal"
                  @click="selectArticle(art.slug)"
                >
                  <GlassIcon :name="art.icon" :size="16" class="shrink-0" />
                  <span class="min-w-0 flex-1 truncate">{{ art.title }}</span>
                </Button>
              </div>
            </div>
          </nav>

          <Separator />

          <div class="flex items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground">
            <span>{{ ht('Быстрый вызов откуда угодно') }}</span>
            <Badge variant="outline" class="font-mono text-xs">F1</Badge>
          </div>
        </div>
      </aside>

      <!-- Центр: чтение статьи (без вложенного <main>, так как оболочка App.vue уже рендерит <main>) -->
      <section ref="readerRef" :aria-label="ht('Статья справки')" class="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-5 md:px-10 md:py-6">
        <div v-if="activeArticle" class="mx-auto max-w-3xl">
          <HelpArticleBody
            :article="activeArticle"
            :all-articles="accessibleArticles"
            :updates="activeUpdates"
            :can-open-knowledge="canOpenKnowledge"
            :can-open-ai="canOpenAi"
            anchor-prefix="help-page"
            @select-article="selectArticle"
            @open-about="emit('open-about')"
            @open-knowledge="emit('open-knowledge')"
            @open-ai="emit('open-ai')"
            @report-bug="emit('report-bug')"
          />
        </div>
      </section>

      <!-- Правая колонка: «На этой странице» -->
      <aside
        v-if="activeArticle && activeArticle.headings.length > 1"
        :aria-label="ht('Оглавление статьи')"
        class="hidden w-56 shrink-0 overflow-y-auto border-l border-border/60 px-4 py-6 xl:block"
      >
        <p class="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {{ ht('На этой странице') }}
        </p>
        <nav :aria-label="ht('На этой странице')" class="space-y-1">
          <Button
            v-for="h in activeArticle.headings"
            :key="h.id"
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto min-h-6 w-full justify-start whitespace-normal px-2 py-1 text-left text-xs font-normal text-muted-foreground hover:text-foreground"
            @click="scrollToHeading(h.id)"
          >
            {{ h.text }}
          </Button>
        </nav>
      </aside>
    </div>
  </div>
</template>
