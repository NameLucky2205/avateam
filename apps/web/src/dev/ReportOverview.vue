<script setup lang="ts">
// «Главное»: четыре числа, скорость и возвраты, прогноз релиза и путь задачи (GitLab #396).
import { computed } from 'vue';
import type { ReportMain } from '../api/dev-reports';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import ReportPathBlock from './ReportPathBlock.vue';
import ReportReleaseBlock from './ReportReleaseBlock.vue';
import ReportReturnsBlock from './ReportReturnsBlock.vue';
import ReportSpeedBlock from './ReportSpeedBlock.vue';
import { ddmm, points } from './backlog-rows';
import {
  cyclePick, daysText, donePick, forecastDay, isEmptyReport, noForecast, periodWord, releaseName, releaseVerdict, spanText, speedValue,
  type ReportPick,
} from './report-main-view';
import { t, tp } from '@/i18n';

const props = defineProps<{ main: ReportMain }>();
const emit = defineEmits<{ pick: [pick: ReportPick]; 'open-record': [id: number]; 'open-board': [boardId: number]; release: [id: number] }>();

interface Tile { key: string; value: string; label: string; note: string; tone?: string; pick: ReportPick | null }
const tiles = computed<Tile[]>(() => {
  const { speed, release, path, returns, mode, periods } = props.main;
  const list: Tile[] = [];
  if (speed) {
    list.push({
      key: 'speed', value: speed.average == null ? '—' : speedValue(speed.average, speed.unit),
      label: speed.average == null
        ? (mode === 'sprints' ? t('закрытых спринтов ещё нет') : t('закрытых недель ещё нет'))
        : (mode === 'sprints' ? t('за спринт, среднее по {v0}', { v0: speed.averageOver }) : t('за неделю, среднее по {v0}', { v0: speed.averageOver })),
      note: speed.previousAverage == null ? t('сравнить пока не с чем') : `${tp(speed.previousOver, ['прошлый', 'прошлые', 'прошлые'], ['last', 'last'])} ${speed.previousOver} ${periodWord(mode, speed.previousOver)}: ${points(speed.previousAverage)}`,
      pick: donePick(props.main),
    });
    const verdict = release && releaseVerdict(release);
    list.push({
      key: 'release', value: release?.p85 ? forecastDay(release.p85) : '—',
      label: release ? t('прогноз релиза {v0}', { v0: releaseName(release) }) : t('прогноз релиза'),
      note: !release ? t('открытых релизов нет') : noForecast(release) ? t('для прогноза мало данных') : verdict ? t('срок {v0}, {v1}', { v0: forecastDay(release.endsOn!), v1: verdict.spare }) : t('срок у релиза не указан'),
      tone: verdict?.tone === 'danger' ? 'text-status-danger-fg' : verdict?.tone === 'warning' ? 'text-status-warning-fg' : undefined,
      pick: release ? { title: t('{v0}: осталось сделать', { v0: releaseName(release) }), ids: release.remainingIds } : null,
    });
  }
  const { cycle } = path;
  list.push({
    key: 'cycle', value: cycle.avgDays == null ? '—' : cycle.avgDays < 0.1 ? t('меньше 3 часов') : daysText(cycle.avgDays), label: cycle.toProd ? t('от «в работе» до прода') : t('от «в работе» до «Готово»'),
    note: cycle.avgDays == null ? t('с {v0} таких задач нет', { v0: ddmm(path.since) }) : cycle.previousDays == null ? t('сравнить пока не с чем') : t('было {v0}', { v0: points(cycle.previousDays) }), pick: cyclePick(props.main),
  }, {
    key: 'returns', value: `${returns.total} ${tp(returns.total, ['возврат', 'возврата', 'возвратов'], ['return', 'returns'])}`, label: t('с проверки за {v0}', { v0: spanText(mode, periods.length) }),
    note: returns.top ? (returns.top.count > 1 ? t('из них {v0} у {v1}', { v0: returns.top.count, v1: returns.top.key }) : t('каждую задачу — по разу')) : t('за это время не возвращали'),
    pick: { title: t('Возвращали с проверки'), ids: returns.ids },
  });
  return list;
});
</script>

<template>
  <Card v-if="isEmptyReport(main)" class="flex flex-col items-center gap-2 p-10 text-center" data-test="report-empty">
    <p class="font-medium">{{ t('Пока считать не по чему') }}</p>
    <p class="max-w-md text-sm text-muted-foreground"> {{ t('Отчёт собирается сам: из переходов задач по колонкам, закрытых спринтов и выкладок. Как только первые задачи пройдут путь, здесь появятся числа.') }} </p>
  </Card>
  <div v-else class="grid gap-4">
    <div class="grid grid-cols-2 gap-3" :class="tiles.length > 2 ? 'lg:grid-cols-4' : ''">
      <Card v-for="tile in tiles" :key="tile.key" class="relative min-w-0 p-3 transition-colors sm:p-4" :class="tile.pick?.ids.length ? 'hover:border-primary/40' : ''" :data-test="`report-tile-${tile.key}`">
        <p class="text-xl font-semibold tabular-nums">
          <Button
            v-if="tile.pick?.ids.length"
            type="button"
            variant="ghost"
            size="xs"
            class="inline h-auto whitespace-normal rounded border-0 p-0 text-left text-xl font-semibold tabular-nums hover:bg-transparent hover:text-primary active:bg-transparent motion-safe:active:translate-y-0 after:absolute after:inset-0 after:rounded-card"
            :class="tile.tone"
            :title="t('Показать задачи: {v0}', { v0: tile.pick.title })"
            @click="emit('pick', tile.pick)"
          >{{ tile.value }}</Button>
          <span v-else :class="tile.tone">{{ tile.value }}</span>
        </p>
        <p class="mt-1.5 text-[13px] text-muted-foreground">{{ tile.label }}</p>
        <p class="mt-1 text-[13px] text-muted-foreground">{{ tile.note }}</p>
      </Card>
    </div>
    <div class="grid gap-4" :class="main.speed ? 'lg:grid-cols-2' : ''">
      <ReportSpeedBlock v-if="main.speed" :main="main" @pick="(p) => emit('pick', p)" />
      <ReportReturnsBlock :main="main" @pick="(p) => emit('pick', p)" />
    </div>
    <ReportReleaseBlock :main="main" @pick="(p) => emit('pick', p)" @open-board="(id) => emit('open-board', id)" @release="(id) => emit('release', id)" />
    <ReportPathBlock :main="main" @pick="(p) => emit('pick', p)" @open-record="(id) => emit('open-record', id)" />
  </div>
</template>
