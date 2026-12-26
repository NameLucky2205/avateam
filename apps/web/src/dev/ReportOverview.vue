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
import { plural } from './intake-rows';
import {
  cyclePick, daysText, donePick, forecastDay, isEmptyReport, noForecast, periodWord, releaseName, releaseVerdict, spanText, speedValue,
  type ReportPick,
} from './report-main-view';

const props = defineProps<{ main: ReportMain }>();
const emit = defineEmits<{ pick: [pick: ReportPick]; 'open-record': [id: number]; 'open-board': [boardId: number]; release: [id: number] }>();

interface Tile { key: string; value: string; label: string; note: string; tone?: string; pick: ReportPick | null }
const tiles = computed<Tile[]>(() => {
  const { speed, release, path, returns, mode, periods } = props.main;
  const list: Tile[] = [];
  if (speed) {
    list.push({
      key: 'speed', value: speed.average == null ? '—' : speedValue(speed.average, speed.unit),
      label: speed.average == null ? `закрытых ${mode === 'sprints' ? 'спринтов' : 'недель'} ещё нет` : `за ${mode === 'sprints' ? 'спринт' : 'неделю'}, среднее по ${speed.averageOver}`,
      note: speed.previousAverage == null ? 'сравнить пока не с чем' : `${plural(speed.previousOver, 'прошлый', 'прошлые', 'прошлые')} ${speed.previousOver} ${periodWord(mode, speed.previousOver)}: ${points(speed.previousAverage)}`,
      pick: donePick(props.main),
    });
    const verdict = release && releaseVerdict(release);
    list.push({
      key: 'release', value: release?.p85 ? forecastDay(release.p85) : '—',
      label: release ? `прогноз релиза ${releaseName(release)}` : 'прогноз релиза',
      note: !release ? 'открытых релизов нет' : noForecast(release) ? 'для прогноза мало данных' : verdict ? `срок ${forecastDay(release.endsOn!)}, ${verdict.spare}` : 'срок у релиза не указан',
      tone: verdict?.tone === 'danger' ? 'text-status-danger-fg' : verdict?.tone === 'warning' ? 'text-status-warning-fg' : undefined,
      pick: release ? { title: `${releaseName(release)}: осталось сделать`, ids: release.remainingIds } : null,
    });
  }
  const { cycle } = path;
  list.push({
    key: 'cycle', value: cycle.avgDays == null ? '—' : cycle.avgDays < 0.1 ? 'меньше 3 часов' : daysText(cycle.avgDays), label: cycle.toProd ? 'от «в работе» до прода' : 'от «в работе» до «Готово»',
    note: cycle.avgDays == null ? `с ${ddmm(path.since)} таких задач нет` : cycle.previousDays == null ? 'сравнить пока не с чем' : `было ${points(cycle.previousDays)}`, pick: cyclePick(props.main),
  }, {
    key: 'returns', value: `${returns.total} ${plural(returns.total, 'возврат', 'возврата', 'возвратов')}`, label: `с проверки за ${spanText(mode, periods.length)}`,
    note: returns.top ? (returns.top.count > 1 ? `из них ${returns.top.count} у ${returns.top.key}` : 'каждую задачу — по разу') : 'за это время не возвращали',
    pick: { title: 'Возвращали с проверки', ids: returns.ids },
  });
  return list;
});
</script>

<template>
  <Card v-if="isEmptyReport(main)" class="flex flex-col items-center gap-2 p-10 text-center" data-test="report-empty">
    <p class="font-medium">Пока считать не по чему</p>
    <p class="max-w-md text-sm text-muted-foreground">
      Отчёт собирается сам: из переходов задач по колонкам, закрытых спринтов и выкладок. Как только первые задачи пройдут путь, здесь появятся числа.
    </p>
  </Card>
  <div v-else class="grid gap-4">
    <div class="grid grid-cols-2 gap-3" :class="tiles.length > 2 ? 'lg:grid-cols-4' : ''">
      <Card v-for="t in tiles" :key="t.key" class="relative min-w-0 p-3 transition-colors sm:p-4" :class="t.pick?.ids.length ? 'hover:border-primary/40' : ''" :data-test="`report-tile-${t.key}`">
        <p class="text-xl font-semibold tabular-nums">
          <Button
            v-if="t.pick?.ids.length"
            type="button"
            variant="ghost"
            size="xs"
            class="inline h-auto whitespace-normal rounded border-0 p-0 text-left text-xl font-semibold tabular-nums hover:bg-transparent hover:text-primary active:bg-transparent motion-safe:active:translate-y-0 after:absolute after:inset-0 after:rounded-card"
            :class="t.tone"
            :title="`Показать задачи: ${t.pick.title}`"
            @click="emit('pick', t.pick)"
          >{{ t.value }}</Button>
          <span v-else :class="t.tone">{{ t.value }}</span>
        </p>
        <p class="mt-1.5 text-[13px] text-muted-foreground">{{ t.label }}</p>
        <p class="mt-1 text-[13px] text-muted-foreground">{{ t.note }}</p>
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
