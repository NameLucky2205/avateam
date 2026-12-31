<script setup lang="ts">
// Контекстная справка (F1 / кнопка «?»): открывается боковой панелью справа,
// как «Спросить ИИ», оставляя рабочий экран на месте. Показывает инструкцию
// именно по текущему разделу, поиск по всем статьям и шпаргалку клавиш.

import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { getLocale } from '@avateam/shared';
import { ArrowRight, GlassIcon, Maximize2, Search, X } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import type { ChangelogHistory } from '../api';
import HelpArticleBody from './HelpArticleBody.vue';
import { getHelpArticles, loadHelpChangelog } from './help-catalog';
import { ht } from './help-i18n';
import {
  filterAccessibleHelp,
  groupHelpByCategory,
  recentUpdatesForSection,
  resolveContextArticleSlug,
  searchHelpArticles,
} from './help-parser';

type DrawerTab = 'context' | 'all' | 'shortcuts';

const locale = computed(() => getLocale());

const tabOptions = computed<readonly SegmentedOption<DrawerTab>[]>(() => [
  { value: 'context', label: ht('По разделу', undefined, locale.value) },
  { value: 'all', label: ht('Все темы', undefined, locale.value) },
  { value: 'shortcuts', label: ht('Клавиши', undefined, locale.value) },
]);

const props = withDefaults(defineProps<{
  open: boolean;
  /** Текущий экран (например, mail, type:task, documents, dev). */
  screenKey: string;
  /** Явно запрошенная тема при открытии (например, из «Что нового»). */
  initialTopic?: string | null;
  /** Проверка прав доступа пользователя к разделу (sectionOpen). */
  isSectionOpen: (sectionKey: string) => boolean;
  canOpenKnowledge?: boolean;
  canOpenAi?: boolean;
}>(), {
  initialTopic: null,
  canOpenKnowledge: false,
  canOpenAi: false,
});

const emit = defineEmits<{
  (e: 'update:open', value: boolean): void;
  /** Развернуть выбранную тему в полноэкранном Справочном центре (#view=help). */
  (e: 'expand', slug: string): void;
  (e: 'open-about'): void;
  (e: 'open-knowledge'): void;
  (e: 'open-ai'): void;
  (e: 'report-bug'): void;
}>();

const openProxy = computed({
  get: () => props.open,
  set: (v: boolean) => emit('update:open', v),
});

const accessibleArticles = computed(() =>
  filterAccessibleHelp(getHelpArticles(locale.value), props.isSectionOpen),
);
const categories = computed(() => groupHelpByCategory(accessibleArticles.value, locale.value));
const contextSlug = computed(() => resolveContextArticleSlug(props.screenKey, accessibleArticles.value));

const activeTab = ref<DrawerTab>('context');
const selectedSlug = ref<string>(contextSlug.value);
const query = ref('');
const changelog = ref<ChangelogHistory | null>(null);
const scrollBodyRef = ref<HTMLElement | null>(null);

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    query.value = '';
    const requested = props.initialTopic && accessibleArticles.value.some((a) => a.slug === props.initialTopic)
      ? props.initialTopic
      : contextSlug.value;
    selectedSlug.value = requested;
    activeTab.value = requested === 'shortcuts' ? 'shortcuts' : 'context';
    void loadHelpChangelog().then((h) => { changelog.value = h; });
  },
  { immediate: true },
);

watch(activeTab, (tab) => {
  query.value = '';
  if (tab === 'shortcuts') {
    selectedSlug.value = 'shortcuts';
  } else if (tab === 'context' && selectedSlug.value === 'shortcuts' && contextSlug.value !== 'shortcuts') {
    selectedSlug.value = contextSlug.value;
  }
  scrollBodyRef.value?.scrollTo({ top: 0 });
});

const activeArticle = computed(() => {
  const slug = activeTab.value === 'shortcuts' ? 'shortcuts' : selectedSlug.value;
  return accessibleArticles.value.find((a) => a.slug === slug) ?? accessibleArticles.value[0];
});

const activeUpdates = computed(() =>
  activeArticle.value
    ? recentUpdatesForSection(changelog.value, activeArticle.value.changelog, 3, locale.value)
    : [],
);

const searchHits = computed(() => searchHelpArticles(accessibleArticles.value, query.value));

function selectArticle(slug: string): void {
  selectedSlug.value = slug;
  query.value = '';
  activeTab.value = slug === 'shortcuts' ? 'shortcuts' : 'context';
  scrollBodyRef.value?.scrollTo({ top: 0 });
}

function expandCurrent(): void {
  emit('expand', activeArticle.value?.slug ?? contextSlug.value);
}

let bugReportTimer: ReturnType<typeof setTimeout> | null = null;

function onReportBug(): void {
  openProxy.value = false;
  if (bugReportTimer) clearTimeout(bugReportTimer);
  // Даём панели закрыться до снятия снимка экрана, чтобы закрывающийся drawer не попал в кадр.
  bugReportTimer = setTimeout(() => {
    bugReportTimer = null;
    emit('report-bug');
  }, 150);
}

onBeforeUnmount(() => {
  if (bugReportTimer) {
    clearTimeout(bugReportTimer);
    bugReportTimer = null;
  }
});
</script>

<template>
  <Sheet v-model:open="openProxy">
    <SheetContent
      side="right"
      :show-close="false"
      data-bug-ignore
      :description="ht('Контекстная справка Team ERP по текущему разделу')"
      class="flex w-full max-w-[36rem] flex-col gap-0 p-0 sm:max-w-[36rem]"
    >
      <div class="flex min-h-0 flex-1 flex-col" data-test="help-drawer">
      <!-- Шапка панели -->
      <header class="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div class="flex min-w-0 items-center gap-2">
          <GlassIcon name="circle-question-mark" :size="22" class="shrink-0" />
          <SheetTitle class="truncate text-sm font-semibold text-foreground">
            {{ ht('Справка Team ERP') }}
          </SheetTitle>
          <kbd class="hidden rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-xs font-medium text-muted-foreground sm:inline-flex">
            F1
          </kbd>
        </div>

        <div class="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="gap-1.5 text-xs text-muted-foreground hover:text-foreground"
            :aria-label="ht('На весь экран')"
            :title="ht('Открыть Справочный центр во весь экран')"
            data-test="help-drawer-expand"
            @click="expandCurrent"
          >
            <Maximize2 class="size-3.5" />
            <span class="hidden sm:inline">{{ ht('На весь экран') }}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            :aria-label="ht('Закрыть справку')"
            :title="ht('Закрыть (Esc)')"
            @click="openProxy = false"
          >
            <X class="size-4" />
          </Button>
        </div>
      </header>

      <!-- Поиск и режимы -->
      <div class="space-y-2.5 border-b border-border bg-surface-subtle/50 px-4 py-2.5">
        <div class="relative">
          <Search class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            v-model="query"
            type="search"
            :placeholder="ht('Поиск по справке (почта, SLA, 1С, клавиши…)')"
            :aria-label="ht('Поиск по справке')"
            data-test="help-drawer-search"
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

        <div class="flex items-center justify-between gap-2">
          <SegmentedControl
            v-model="activeTab"
            :options="tabOptions"
            mode="tab"
            size="xs"
            :aria-label="ht('Режим справки')"
          />
          <Button
            v-if="activeTab === 'context' && activeArticle && activeArticle.slug !== contextSlug"
            type="button"
            variant="link"
            size="xs"
            class="h-auto p-0 text-xs"
            @click="selectArticle(contextSlug)"
          >
            {{ ht('К текущему разделу') }}
          </Button>
        </div>
      </div>

      <!-- Контент -->
      <div ref="scrollBodyRef" class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <!-- Результаты поиска -->
        <div v-if="query.trim()" class="space-y-2" data-test="help-drawer-search-results">
          <p class="text-xs text-muted-foreground">
            {{ ht('Найдено статей:') }} <strong class="text-foreground">{{ searchHits.length }}</strong>
          </p>
          <div
            v-if="searchHits.length === 0"
            class="space-y-2 rounded-lg border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground"
          >
            <p>{{ ht('По запросу «{query}» ничего не найдено. Попробуйте другое слово или откройте список всех тем.', { query: query.trim() }) }}</p>
            <Button
              type="button"
              variant="link"
              size="xs"
              class="h-auto p-0 text-xs"
              data-test="help-drawer-show-all"
              @click="query = ''; activeTab = 'all'"
            >
              {{ ht('Показать все темы') }}
            </Button>
          </div>
          <div v-else class="space-y-1.5">
            <Button
              v-for="hit in searchHits"
              :key="hit.article.slug"
              type="button"
              variant="outline"
              size="sm"
              class="h-auto w-full flex-col items-start gap-1 whitespace-normal px-3 py-2.5 text-left font-normal"
              @click="selectArticle(hit.article.slug)"
            >
              <div class="flex w-full items-center gap-2">
                <GlassIcon :name="hit.article.icon" :size="18" class="shrink-0" />
                <span class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{{ hit.article.title }}</span>
                <Badge variant="outline" class="shrink-0 text-xs">{{ hit.article.category }}</Badge>
              </div>
              <span v-if="hit.matchedHeading" class="text-xs font-medium text-text-accent">
                {{ ht('Раздел: {heading}', { heading: hit.matchedHeading }) }}
              </span>
              <span class="line-clamp-2 text-xs text-muted-foreground">
                {{ hit.article.summary }}
              </span>
            </Button>
          </div>
        </div>

        <!-- Дерево всех тем -->
        <div v-else-if="activeTab === 'all'" class="space-y-5" data-test="help-drawer-catalog">
          <section v-for="group in categories" :key="group.category" class="space-y-1.5">
            <h3 class="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {{ group.category }}
            </h3>
            <div class="space-y-1">
              <Button
                v-for="art in group.articles"
                :key="art.slug"
                type="button"
                variant="ghost"
                size="sm"
                :selected="art.slug === selectedSlug"
                class="h-auto w-full items-start justify-start gap-2.5 whitespace-normal px-2.5 py-2 text-left font-normal"
                @click="selectArticle(art.slug)"
              >
                <GlassIcon :name="art.icon" :size="18" class="mt-0.5 shrink-0" />
                <span class="min-w-0 flex-1">
                  <span class="flex items-center gap-1.5">
                    <span class="font-medium text-foreground">{{ art.title }}</span>
                    <Badge v-if="art.slug === contextSlug" variant="soft-info" class="text-xs">{{ ht('Здесь') }}</Badge>
                  </span>
                  <span class="mt-0.5 block line-clamp-2 text-xs text-muted-foreground">{{ art.summary }}</span>
                </span>
                <ArrowRight class="mt-1 size-3.5 shrink-0 text-muted-foreground/70" />
              </Button>
            </div>
          </section>
        </div>

        <!-- Статья текущего раздела или «Клавиши» -->
        <HelpArticleBody
          v-else-if="activeArticle"
          :article="activeArticle"
          :all-articles="accessibleArticles"
          :updates="activeUpdates"
          :is-current-context="activeArticle.slug === contextSlug"
          :can-open-knowledge="canOpenKnowledge"
          :can-open-ai="canOpenAi"
          compact
          anchor-prefix="help-drawer"
          @select-article="selectArticle"
          @open-about="openProxy = false; emit('open-about')"
          @open-knowledge="openProxy = false; emit('open-knowledge')"
          @open-ai="openProxy = false; emit('open-ai')"
          @report-bug="onReportBug"
        />
      </div>
      </div>
    </SheetContent>
  </Sheet>
</template>
