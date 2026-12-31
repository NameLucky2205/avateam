<script setup lang="ts">
import { computed } from 'vue';
import { ArrowRight, GlassIcon } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ht } from './help-i18n';
import {
  localizeChangelogSection,
  localizeHelpCategory,
  type HelpArticle,
  type HelpChangelogItem,
} from './help-parser';
import HelpInteractiveDemo from './demos/HelpInteractiveDemo.vue';

const props = withDefaults(defineProps<{
  article: HelpArticle;
  allArticles: readonly HelpArticle[];
  updates?: readonly HelpChangelogItem[];
  compact?: boolean;
  isCurrentContext?: boolean;
  canOpenKnowledge?: boolean;
  canOpenAi?: boolean;
  anchorPrefix?: string;
}>(), {
  updates: () => [],
  compact: false,
  isCurrentContext: false,
  canOpenKnowledge: false,
  canOpenAi: false,
  anchorPrefix: 'help-h',
});

const emit = defineEmits<{
  (e: 'select-article', slug: string): void;
  (e: 'open-about'): void;
  (e: 'open-knowledge'): void;
  (e: 'open-ai'): void;
  (e: 'report-bug'): void;
}>();

const relatedArticles = computed(() => {
  const bySlug = new Map(props.allArticles.map((a) => [a.slug, a]));
  return props.article.related
    .map((slug) => bySlug.get(slug))
    .filter((a): a is HelpArticle => a !== undefined);
});

function headingDomId(id: string): string {
  return `${props.anchorPrefix}-${props.article.slug}-${id}`;
}
</script>

<template>
  <article class="space-y-5" :data-help-article="article.slug">
    <!-- Заголовок и лид -->
    <header class="space-y-2">
      <div class="flex items-start gap-3">
        <GlassIcon :name="article.icon" :size="compact ? 26 : 32" class="mt-0.5 shrink-0" />
        <div class="min-w-0 flex-1 space-y-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {{ localizeHelpCategory(article.category) }}
            </span>
            <Badge v-if="isCurrentContext" variant="soft-info" class="text-xs">
              {{ ht('Текущий раздел') }}
            </Badge>
          </div>
          <h2
            class="font-semibold tracking-tight text-foreground"
            :class="compact ? 'text-base leading-snug' : 'text-xl leading-tight'"
          >
            {{ article.title }}
          </h2>
        </div>
      </div>
      <p class="text-sm leading-relaxed text-muted-foreground">
        {{ article.summary }}
      </p>
    </header>

    <!-- Структурированные блоки статьи (без v-html) -->
    <div class="space-y-4">
      <template v-for="(block, idx) in article.blocks" :key="`${article.slug}-${idx}`">
        <h3
          v-if="block.type === 'heading'"
          :id="headingDomId(block.id)"
          class="scroll-mt-4 pt-1 font-semibold text-foreground"
          :class="compact ? 'text-sm' : 'text-base'"
        >
          {{ block.text }}
        </h3>

        <p
          v-else-if="block.type === 'paragraph'"
          class="text-sm leading-relaxed text-foreground/90"
        >
          <template v-for="(tok, ti) in block.inlines" :key="ti">
            <strong v-if="tok.type === 'strong'" class="font-semibold text-foreground">{{ tok.value }}</strong>
            <kbd
              v-else-if="tok.type === 'code'"
              class="mx-0.5 inline-flex items-center rounded border border-border bg-muted px-1.5 py-px font-mono text-xs font-medium text-foreground"
            >{{ tok.value }}</kbd>
            <template v-else>{{ tok.value }}</template>
          </template>
        </p>

        <ol
          v-else-if="block.type === 'list' && block.ordered"
          class="space-y-2.5 pl-0"
        >
          <li
            v-for="(item, li) in block.items"
            :key="li"
            class="flex items-start gap-2.5 text-sm leading-relaxed text-foreground/90"
          >
            <span
              class="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-[var(--v5b-selected-border)] bg-[var(--v5b-selected-bg)] text-xs font-semibold tabular-nums text-text-accent"
              aria-hidden="true"
            >{{ li + 1 }}</span>
            <span class="min-w-0 flex-1">
              <template v-for="(tok, ti) in item" :key="ti">
                <strong v-if="tok.type === 'strong'" class="font-semibold text-foreground">{{ tok.value }}</strong>
                <kbd
                  v-else-if="tok.type === 'code'"
                  class="mx-0.5 inline-flex items-center rounded border border-border bg-muted px-1.5 py-px font-mono text-xs font-medium text-foreground"
                >{{ tok.value }}</kbd>
                <template v-else>{{ tok.value }}</template>
              </template>
            </span>
          </li>
        </ol>

        <ul
          v-else-if="block.type === 'list'"
          class="space-y-1.5 pl-4 text-sm leading-relaxed text-foreground/90 list-disc marker:text-muted-foreground"
        >
          <li v-for="(item, li) in block.items" :key="li">
            <template v-for="(tok, ti) in item" :key="ti">
              <strong v-if="tok.type === 'strong'" class="font-semibold text-foreground">{{ tok.value }}</strong>
              <kbd
                v-else-if="tok.type === 'code'"
                class="mx-0.5 inline-flex items-center rounded border border-border bg-muted px-1.5 py-px font-mono text-xs font-medium text-foreground"
              >{{ tok.value }}</kbd>
              <template v-else>{{ tok.value }}</template>
            </template>
          </li>
        </ul>

        <Banner
          v-else-if="block.type === 'callout'"
          :tone="block.tone"
          :title="block.title"
        >
          <template v-for="(tok, ti) in block.inlines" :key="ti">
            <strong v-if="tok.type === 'strong'" class="font-semibold">{{ tok.value }}</strong>
            <kbd
              v-else-if="tok.type === 'code'"
              class="mx-0.5 inline-flex items-center rounded border border-current/25 bg-background/70 px-1.5 py-px font-mono text-xs font-medium"
            >{{ tok.value }}</kbd>
            <template v-else>{{ tok.value }}</template>
          </template>
        </Banner>

        <HelpInteractiveDemo
          v-else-if="block.type === 'demo'"
          :demo-id="block.demoId"
        />

        <div
          v-else-if="block.type === 'table'"
          class="overflow-x-auto rounded-lg border border-border bg-surface-card"
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead
                  v-for="(head, hi) in block.headers"
                  :key="hi"
                  class="text-xs font-semibold text-muted-foreground"
                >
                  <template v-for="(tok, ti) in head" :key="ti">
                    <strong v-if="tok.type === 'strong'">{{ tok.value }}</strong>
                    <kbd
                      v-else-if="tok.type === 'code'"
                      class="rounded border border-border bg-muted px-1.5 py-px font-mono text-xs"
                    >{{ tok.value }}</kbd>
                    <template v-else>{{ tok.value }}</template>
                  </template>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow v-for="(row, ri) in block.rows" :key="ri">
                <TableCell
                  v-for="(cell, ci) in row"
                  :key="ci"
                  class="text-xs leading-relaxed text-foreground/90"
                  :class="ci === 0 ? 'whitespace-nowrap font-medium' : ''"
                >
                  <template v-for="(tok, ti) in cell" :key="ti">
                    <strong v-if="tok.type === 'strong'" class="font-semibold text-foreground">{{ tok.value }}</strong>
                    <kbd
                      v-else-if="tok.type === 'code'"
                      class="mx-0.5 inline-flex items-center rounded border border-border bg-muted px-1.5 py-px font-mono text-xs font-medium text-foreground"
                    >{{ tok.value }}</kbd>
                    <template v-else>{{ tok.value }}</template>
                  </template>
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </template>
    </div>

    <!-- Недавние обновления этого раздела из «Что нового» -->
    <Card v-if="updates.length" class="border-border bg-surface-card shadow-none" data-test="help-recent-updates">
      <CardHeader class="flex-row items-center justify-between gap-2 space-y-0 px-4 py-3">
        <CardTitle class="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <GlassIcon name="sparkles" :size="16" />
          {{ ht('Недавние обновления раздела «{section}»', { section: article.changelog ? localizeChangelogSection(article.changelog) : '' }) }}
        </CardTitle>
        <Button
          type="button"
          variant="link"
          size="xs"
          class="min-h-6 shrink-0 px-1.5 text-xs"
          data-test="help-all-versions"
          @click="emit('open-about')"
        >
          {{ ht('Все версии') }}
        </Button>
      </CardHeader>
      <CardContent class="space-y-2 px-4 pb-3 pt-0">
        <div
          v-for="item in updates"
          :key="item.entry.slug"
          class="flex items-start gap-2 text-xs leading-relaxed text-foreground/90"
        >
          <Badge
            :variant="item.entry.kind === 'new' ? 'soft-info' : 'outline'"
            class="mt-0.5 shrink-0 text-xs"
          >
            {{ item.entry.kind === 'new' ? ht('Новое') : ht('Исправлено') }}
          </Badge>
          <span class="min-w-0 flex-1">{{ item.entry.text }}</span>
          <span class="shrink-0 text-xs tabular-nums text-muted-foreground">
            {{ item.versionLabel }}
          </span>
        </div>
      </CardContent>
    </Card>

    <!-- Связанные темы -->
    <section v-if="relatedArticles.length" class="space-y-2" data-test="help-related">
      <h3 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {{ ht('Связанные темы') }}
      </h3>
      <div class="flex flex-wrap gap-2">
        <Button
          v-for="rel in relatedArticles"
          :key="rel.slug"
          type="button"
          variant="outline"
          size="sm"
          class="h-auto gap-2 px-2.5 py-1.5 text-xs font-normal"
          @click="emit('select-article', rel.slug)"
        >
          <GlassIcon :name="rel.icon" :size="16" />
          <span>{{ rel.title }}</span>
          <ArrowRight class="size-3.5 text-muted-foreground" />
        </Button>
      </div>
    </section>

    <Separator />

    <!-- Гибридные быстрые переходы: База знаний, ИИ-ассистент, Жучок -->
    <footer class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
      <span class="text-xs text-muted-foreground">{{ ht('Не нашли ответ?') }}</span>
      <div class="flex flex-wrap items-center gap-1.5">
        <Button
          v-if="canOpenKnowledge"
          type="button"
          variant="outline"
          size="xs"
          data-test="help-go-knowledge"
          @click="emit('open-knowledge')"
        >
          <GlassIcon name="wiki" :size="15" />
          {{ ht('База знаний компании') }}
        </Button>
        <Button
          v-if="canOpenAi"
          type="button"
          variant="outline"
          size="xs"
          data-test="help-go-ai"
          @click="emit('open-ai')"
        >
          <GlassIcon name="ai" :size="15" />
          {{ ht('Спросить ИИ') }}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-test="help-report-bug"
          @click="emit('report-bug')"
        >
          <GlassIcon name="bug" :size="15" />
          {{ ht('Сообщить о проблеме') }}
        </Button>
      </div>
    </footer>
  </article>
</template>
