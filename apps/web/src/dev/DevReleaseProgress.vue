<script setup lang="ts">
// Ход релиза (GitLab #392): полоса, сроки, плитки, доли проектов и докуда дошёл код.
// В очках — когда оценено почти всё, иначе в задачах. Пока задачи не пришли — доли с сервера.
import { computed } from 'vue';
import type { ReleaseCard, ReleaseTasks } from '../api/dev-product-releases';
import { Progress } from '@/components/ui/progress';
import DevReleaseShares from './DevReleaseShares.vue';
import DevTag from './DevTag.vue';
import { doneText, RELEASE_SCOPE_NOTE, RELEASE_STATE, showsShares } from './product-release';
import { releaseProgress, releaseStages } from './release-tasks';
import { t } from '@/i18n';

const props = defineProps<{ release: ReleaseCard; data: ReleaseTasks | null }>();

const progress = computed(() => (props.data ? releaseProgress(props.release, props.data, new Date()) : null));
const stages = computed(() => (props.data ? releaseStages(props.data.tasks) : []));
const TILE = { ok: 'text-status-success-fg', warn: 'text-status-warning-fg' } as const;
const heading = 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';
</script>

<template>
  <section class="rounded-lg border border-border bg-card px-3 py-3 sm:px-4" :aria-label="t('Ход релиза')" data-test="release-progress">
    <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h4 :class="heading" data-test="release-summary">{{ t('Ход ·') }} {{ progress?.headline ?? doneText(release) }}</h4>
      <p v-if="progress?.time" class="text-xs" :class="progress.late ? 'font-medium text-status-danger-fg' : 'text-muted-foreground'" data-test="release-time">{{ progress.time }}</p>
    </div>
    <Progress
      class="mt-2.5 h-1.5 bg-foreground/10 [&>*]:bg-status-success-icon" :model-value="progress?.percent ?? release.percent"
      :aria-label="t('Релиз готов на {v0}%', { v0: progress?.percent ?? release.percent })"
    />
    <ul v-if="progress" class="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4" :aria-label="t('Показатели релиза')">
      <li v-for="tile in progress.tiles" :key="tile.key" class="min-w-0 rounded-md bg-foreground/5 px-3 py-2.5" :data-test="`release-tile-${tile.key}`">
        <p class="text-lg font-semibold leading-6 tabular-nums" :class="tile.tone && TILE[tile.tone]">{{ tile.value }}</p>
        <p class="mt-0.5 text-xs text-muted-foreground">{{ tile.label }}</p>
      </li>
    </ul>
    <template v-if="showsShares(release)">
      <h5 class="mb-1.5 mt-4 text-xs font-medium">{{ t('По проектам') }}</h5>
      <DevReleaseShares :release="release" />
    </template>
    <p class="mt-3 text-xs text-muted-foreground">{{ t('Все числа —') }} {{ t(RELEASE_SCOPE_NOTE) }}.</p>
  </section>

  <section class="rounded-lg border border-border bg-card px-3 py-3 sm:px-4" :aria-label="t('Версия и окружения')" data-test="release-stages">
    <h4 class="mb-2" :class="heading">{{ t('Версия и окружения') }}</h4>
    <dl class="grid gap-2">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
        <dt class="w-28 shrink-0 text-muted-foreground">{{ t('Версия') }}</dt>
        <dd class="flex items-center gap-2"><span>{{ release.version ?? t('не задана') }}</span><DevTag :tone="RELEASE_STATE[release.state].dot">{{ t(RELEASE_STATE[release.state].text) }}</DevTag></dd>
      </div>
      <div v-for="stage in stages" :key="stage.name" class="flex flex-wrap items-center gap-x-3 gap-y-1">
        <dt class="w-28 shrink-0 text-muted-foreground">{{ stage.name }}</dt>
        <dd class="min-w-0 flex-1"><DevTag :tone="stage.done ? 'success' : 'neutral'">{{ stage.text }}</DevTag></dd>
        <dd class="text-xs text-muted-foreground max-sm:w-full">{{ stage.detail }}</dd>
      </div>
    </dl>
    <p v-if="data && !stages.length" class="mt-2 text-xs text-muted-foreground">{{ t('У задач релиза ещё нет кода или у их проектов не включена схема выкладки.') }}</p>
  </section>
</template>
