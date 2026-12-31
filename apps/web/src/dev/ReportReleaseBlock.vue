<script setup lang="ts">
// «Когда выйдет релиз»: даты с шансом 50, 85 и 95% и срок. Расчёт — общий с «Релизами» и «Проектами».
import { computed } from 'vue';
import type { ReportMain } from '../api/dev-reports';
import { Button } from '@/components/ui/button';
import DevTag from './DevTag.vue';
import DevSelect from './DevSelect.vue';
import ReportBlock from './ReportBlock.vue';
import { tasksText } from './backlog-rows';
import { forecastDay, noForecast, releaseName, releaseVerdict, type ReportPick } from './report-main-view';
import { t, intlLocale, tp } from '@/i18n';

const props = defineProps<{ main: ReportMain }>();
const emit = defineEmits<{ pick: [pick: ReportPick]; 'open-board': [boardId: number]; release: [id: number] }>();

const release = computed(() => props.main.release);
const releaseOptions = computed(() => props.main.releases.map((r) => ({ value: r.id, label: `${r.productName} · ${releaseName(r)}` })));
const why = computed(() => release.value && noForecast(release.value));
const verdict = computed(() => release.value && releaseVerdict(release.value));
const dates = computed(() => (release.value ? [
  { date: release.value.p50, chance: t('шанс 50%') },
  { date: release.value.p85, chance: t('шанс 85%, это и есть прогноз') },
  { date: release.value.p95, chance: t('шанс 95%') },
] : []));
const left = computed(() => {
  const n = release.value?.remainingIds.length ?? 0;
  return n ? `${tp(n, ['осталась', 'осталось', 'осталось'], ['left:', 'left:'])} ${tasksText(n)}` : t('всё закрыто');
});
</script>

<template>
  <ReportBlock v-if="release" :title="t('Когда выйдет {v0}', { v0: releaseName(release) })" data-test="report-release">
    <template #actions>
      <DevSelect
        v-if="main.releases.length > 1" :model-value="release.id" :options="releaseOptions" :aria-label="t('Релиз для прогноза')" data-test="report-release-select"
        class="h-7 w-auto max-w-full gap-1.5 bg-background px-2 text-xs shadow-none"
        @change="(id) => emit('release', id)"
      />
      <Button
        type="button"
        variant="link"
        size="xs"
        :disabled="!release.remainingIds.length"
        data-test="report-release-left"
        class="h-auto min-h-6 rounded border-0 p-0 text-[13px] font-normal disabled:text-muted-foreground"
        @click="emit('pick', { title: t('{v0}: осталось сделать', { v0: releaseName(release) }), ids: release.remainingIds })"
      >{{ left }}</Button>
      <Button type="button" variant="ghost" size="sm" @click="emit('open-board', release.boardId)">{{ t('Открыть релиз') }}</Button>
    </template>
    <p v-if="why" class="px-4 pt-4 text-sm text-muted-foreground" data-test="report-no-forecast">{{ why }}</p>
    <dl class="grid grid-cols-2 gap-x-4 gap-y-4 p-4 md:grid-cols-4">
      <template v-if="!why">
        <div v-for="d in dates" :key="d.chance" class="flex min-w-0 flex-col-reverse justify-end">
          <dt class="text-[13px] text-muted-foreground">{{ d.chance }}</dt>
          <dd class="text-xl font-semibold tabular-nums">{{ d.date ? forecastDay(d.date) : t('не раньше чем через 2 года') }}</dd>
        </div>
      </template>
      <div class="flex min-w-0 flex-col items-start">
        <dd class="text-xl font-semibold tabular-nums">{{ release.endsOn ? forecastDay(release.endsOn) : t('без срока') }}</dd>
        <dt class="max-w-full">
          <DevTag v-if="verdict" :tone="verdict.tone">{{ verdict.label }}</DevTag>
          <span v-else class="text-[13px] text-muted-foreground">{{ release.endsOn ? t('срок релиза') : t('срок у релиза не указан') }}</span>
        </dt>
      </div>
    </dl>
    <p v-if="!why" class="border-t border-border/60 px-4 py-2 text-xs text-muted-foreground"> {{ t('По темпу продукта за последние 12 недель: в среднем') }} {{ release.weeklyThroughput.toLocaleString(intlLocale()) }} {{ tp(Math.round(release.weeklyThroughput), ['задача', 'задачи', 'задач'], ['task', 'tasks']) }} {{ t('в неделю. Выходные учтены, новые задачи — нет.') }} </p>
  </ReportBlock>
</template>
