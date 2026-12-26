<script setup lang="ts">
// Карточка продукта на экране «Проекты» (GitLab #389): что стоит на проде и на тесте, ход
// ближайшего релиза, срок и прогноз. Данных нет — карточка говорит, чего не хватает и где
// это задать: ноль или прочерк читались бы как «ничего не сделано».
import { computed } from 'vue';
import type { OverviewProduct, OverviewStand } from '../api/dev-projects';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import DevTag from './DevTag.vue';
import DevToneBar from './DevToneBar.vue';
import DevProjectLogo from './DevProjectLogo.vue';
import { dayWithYear } from './dev-dates';
import { RELEASE_SCOPE_NOTE } from './product-release';
import { forecastGap, productState, shortDay } from './projects-overview';
import { forecastBest, forecastDay } from './release-list';
import { t, tp } from '@/i18n';

const props = defineProps<{ product: OverviewProduct }>();
const emit = defineEmits<{
  (e: 'open', id: number): void;
  (e: 'open-code', id: number): void;
  (e: 'open-releases', id: number): void;
  (e: 'open-board', boardId: number, projectId: number): void;
  (e: 'open-settings', id: number, section: 'deploy' | 'team'): void;
}>();

const state = computed(() => productState(props.product));
const rel = computed(() => props.product.release);
const stands = computed(() => {
  const all = [
    { key: 'prod', label: t('ПРОД'), tone: 'success', stand: props.product.prod },
    { key: 'test', label: t('ТЕСТ'), tone: 'warning', stand: props.product.test },
  ] as const;
  return props.product.stages ? all.filter((s) => props.product.stages!.includes(s.key)) : all;
});
const standText = (s: OverviewStand): string => s.version ?? s.sha;
const standHint = (s: OverviewStand): string =>
  [`${s.stage}: ${s.repo}`, t('коммит {v0}', { v0: s.sha }), s.at ? t('выложен {v0}', { v0: dayWithYear(s.at) }) : '', s.version ? '' : t('Выложена ветка, а не тег, поэтому вместо номера версии — коммит')]
    .filter(Boolean).join('\n');
const releaseLine = computed(() => {
  const r = rel.value;
  if (!r) return '';
  const name = r.version && !r.name.includes(r.version) ? `${r.version} · ${r.name}` : r.name;
  return /^релиз/i.test(name) ? name : t('Релиз {v0}', { v0: name });
});
</script>

<template>
  <Card class="flex min-w-0 flex-col gap-2.5 p-4" :data-test="`product-${product.id}`">
    <div class="flex items-center gap-2">
      <DevProjectLogo :name="product.title" :logo-url="product.logoUrl" variant="dot" />
      <h2 class="min-w-0 grow truncate text-sm font-medium" :title="product.title">{{ product.title }}</h2>
      <DevTag :tone="state.tone" :title="state.text">{{ state.label }}</DevTag>
    </div>

    <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5">
      <template v-if="product.schemeProjectId !== null">
        <div v-for="s in stands" :key="s.key" class="flex min-w-0 items-center gap-2" :data-test="`stand-${s.key}`">
          <DevTag :tone="s.tone">{{ s.label }}</DevTag>
          <Button
            v-if="s.stand"
            type="button"
            variant="link"
            size="xs"
            class="flex h-auto items-baseline justify-start gap-1.5 rounded p-0 text-left font-normal text-foreground"
            :title="standHint(s.stand)"
            @click="emit('open-code', product.schemeProjectId!)"
          >
            <span :class="s.stand.version ? 'text-xl font-semibold leading-7 tabular-nums' : 'font-mono text-base leading-7'">{{ standText(s.stand) }}</span>
            <span v-if="!s.stand.version && s.stand.at" class="text-xs text-muted-foreground">{{ shortDay(s.stand.at) }}</span>
          </Button>
          <span v-else class="text-xs leading-7 text-muted-foreground">{{ t('выкладок ещё не было') }}</span>
        </div>
      </template>
      <p v-else class="text-[13px] leading-7 text-muted-foreground" data-test="no-scheme"> {{ t('Версии не видны: нет схемы выкладки.') }} <Button type="button" variant="link" size="xs" class="h-auto rounded p-0 text-[13px] font-medium" @click="emit('open-settings', product.id, 'deploy')">{{ t('Настроить') }}</Button>
      </p>
    </div>

    <template v-if="rel">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="group grid h-auto w-full grid-cols-1 justify-stretch gap-1.5 whitespace-normal rounded p-0 text-left font-normal hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
        :title="t('Открыть релиз. Готовность — {v0}', { v0: t(RELEASE_SCOPE_NOTE) })"
        data-test="product-release"
        @click="emit('open-board', rel.boardId, product.id)"
      >
        <span class="text-[13px] text-muted-foreground group-hover:text-foreground">
          {{ releaseLine }} · <span class="tabular-nums">{{ rel.total ? t('{v0} из {v1} {v2}', { v0: rel.closed, v1: rel.total, v2: tp(rel.total, ['задачи', 'задач', 'задач'], ['task', 'tasks']) }) : t('задач пока нет') }}</span>
        </span>
        <DevToneBar :percent="rel.percent" :tone="state.tone === 'neutral' ? 'info' : state.tone" :label="t('Готово {v0}%', { v0: rel.percent })" />
      </Button>
    </template>
    <p v-else class="text-[13px] text-muted-foreground" data-test="no-release"> {{ t('Открытого релиза нет — нечего считать.') }} <Button type="button" variant="link" size="xs" class="h-auto rounded p-0 text-[13px] font-medium" @click="emit('open-releases', product.id)">{{ t('Завести релиз') }}</Button>
    </p>

    <div class="mt-auto flex items-center gap-2">
      <p class="min-w-0 grow text-[13px] text-muted-foreground" data-test="product-dates">
        <template v-if="rel">
          <template v-if="rel.endsOn">{{ t('срок') }} <span class="tabular-nums text-foreground">{{ shortDay(rel.endsOn) }}</span></template>
          <Button v-else type="button" variant="link" size="xs" class="h-auto rounded p-0 text-[13px] font-medium" @click="emit('open-board', rel.boardId, product.id)">{{ t('Задать срок') }}</Button>
          ·
          <span
            v-if="product.forecast?.p50" class="underline decoration-dotted underline-offset-2"
            :title="[t('По темпу за 12 недель с шансом 85%'), forecastBest(product.forecast)].filter(Boolean).join(', ')"
          >{{ t('прогноз') }} <span class="tabular-nums text-foreground">{{ forecastDay(product.forecast) }}</span></span>
          <span v-else-if="rel.total > 0 && rel.closed >= rel.total">{{ t('всё закрыто') }}</span>
          <span v-else>{{ forecastGap(product) }}</span>
        </template>
        <Button
          v-else-if="!product.hasOwner"
          type="button"
          variant="link"
          size="xs"
          class="h-auto rounded p-0 text-[13px] font-medium"
          @click="emit('open-settings', product.id, 'team')"
        >{{ t('Назначить ответственного') }}</Button>
        <Button
          v-if="product.openReleases > 1"
          type="button"
          variant="link"
          size="xs"
          class="ml-2 h-auto rounded p-0 text-[13px] font-normal text-muted-foreground hover:text-foreground"
          @click="emit('open-releases', product.id)"
        >{{ t('ещё') }} {{ product.openReleases - 1 }} {{ tp(product.openReleases - 1, ['релиз', 'релиза', 'релизов'], ['release', 'releases']) }}</Button>
      </p>
      <Button type="button" variant="ghost" size="sm" class="-mr-2 shrink-0" @click="emit('open', product.id)">{{ t('Открыть продукт') }}</Button>
    </div>
  </Card>
</template>
