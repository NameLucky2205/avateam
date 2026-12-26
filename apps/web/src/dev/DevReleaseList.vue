<script setup lang="ts">
// Релизы списком (GitLab #392): в работе, впереди, выпущены — со сроком, ходом и состоянием.
// Обычные доски вех стоят ниже: релизами они не стали, но работать с ними продолжают.
import { computed, ref } from 'vue';
import type { Board } from '../api';
import type { ReleaseListItem } from '../api/dev-product-releases';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { dayWithYear } from './dev-dates';
import DevTag from './DevTag.vue';
import { releaseTitle } from './product-release';
import { releaseGroups, releaseMeta, releaseOutlook, releasesSummary } from './release-list';
import { t } from '@/i18n';

const props = defineProps<{
  items: readonly ReleaseListItem[];
  /** Продукт открытого проекта; null — показаны все продукты, и продукт назван в строке. */
  productName: string | null;
  /** Номер доски открытого релиза. */
  selected: number | null;
  /** Доски вех, которые не релизы. */
  plainBoards: readonly Board[];
  /** Можно завести новый релиз. */
  canCreate?: boolean;
}>();
const emit = defineEmits<{ create: []; pick: [boardId: number]; 'open-board': [boardId: number] }>();

const now = new Date();
const SHOWN = 5;
const all = ref(false);
const groups = computed(() => releaseGroups(props.items).map((g) => {
  const long = g.key === 'released' || g.key === 'archived';
  // Открытый релиз видно в списке всегда, даже если он давно выпущен.
  const items = long && !all.value ? g.items.filter((r, i) => i < SHOWN || r.boardId === props.selected) : g.items;
  return { ...g, items, hidden: g.items.length - items.length };
}));
const heading = 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';
</script>

<template>
  <nav class="rounded-lg border border-border bg-card p-3 sm:p-4" :aria-label="t('Релизы')" data-test="release-list">
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <h3 class="text-base font-semibold">{{ t('Релизы') }}</h3>
        <p class="text-xs text-muted-foreground" data-test="release-list-summary">{{ productName ? `${productName} · ` : '' }}{{ releasesSummary(items) }}</p>
      </div>
      <Button v-if="canCreate" type="button" variant="default" size="sm" class="shrink-0" data-test="release-new" @click="emit('create')">{{ t('Новый релиз') }}</Button>
    </div>
    <section v-for="g in groups" :key="g.key" class="mt-4" :aria-label="g.title" :data-test="`release-group-${g.key}`">
      <h4 class="mb-2" :class="heading">{{ g.title }}</h4>
      <ul class="grid gap-2">
        <li v-for="r in g.items" :key="r.id">
          <Button
            type="button" variant="outline" size="default" :aria-current="r.boardId === selected || undefined" :data-test="`release-item-${r.boardId}`"
            class="block h-auto w-full rounded-md px-3 py-2.5 text-left font-normal whitespace-normal shadow-none motion-safe:active:translate-y-0"
            :class="r.boardId === selected ? 'border-primary/30 bg-primary/10 hover:border-primary/40 hover:bg-primary/15' : 'border-border bg-transparent hover:bg-accent'"
            @click="emit('pick', r.boardId)"
          >
            <span class="flex items-start justify-between gap-2">
              <span class="min-w-0 break-words text-sm font-medium">{{ releaseTitle(r) }}</span>
              <DevTag class="shrink-0" :tone="releaseOutlook(r, now).tone">{{ releaseOutlook(r, now).label }}</DevTag>
            </span>
            <span class="mt-1 block text-xs text-muted-foreground">{{ productName ? '' : `${r.productName} · ` }}{{ releaseMeta(r, now) }}</span>
            <span v-if="r.state === 'active' && (r.unverifiedCount ?? 0) > 0" class="mt-1 inline-flex" :data-test="`release-item-qa-${r.boardId}`">
              <DevTag tone="warning" small>{{ t('На проверке QA:') }} {{ r.unverifiedCount }}</DevTag>
            </span>
            <Progress
              v-if="r.state === 'active'" class="mt-2 h-1 bg-foreground/10 [&>*]:bg-status-success-icon"
              :model-value="r.percent" :aria-label="t('Закрыто {v0}% задач', { v0: r.percent })"
            />
          </Button>
        </li>
      </ul>
      <Button v-if="g.hidden" type="button" size="sm" variant="ghost" class="mt-1" @click="all = true">{{ t('Показать ещё') }} {{ g.hidden }}</Button>
    </section>
    <section v-if="plainBoards.length" class="mt-4" :aria-label="t('Доски вех')" data-test="release-plain-boards">
      <h4 class="mb-2" :class="heading">{{ t('Доски вех') }}</h4>
      <ul class="grid gap-1">
        <li v-for="b in plainBoards" :key="b.id">
          <Button
            type="button" variant="ghost" size="sm"
            class="block h-auto w-full rounded-md px-3 py-1.5 text-left text-sm font-normal whitespace-normal hover:bg-accent motion-safe:active:translate-y-0"
            @click="emit('open-board', b.id)"
          >
            <span class="block break-words">{{ b.name }}</span>
            <span class="block text-xs text-muted-foreground">{{ [productName ? '' : b.projectName, b.endsOn ? t('до {v0}', { v0: dayWithYear(b.endsOn) }) : t('без срока')].filter(Boolean).join(' · ') }}</span>
          </Button>
        </li>
      </ul>
    </section>
  </nav>
</template>
