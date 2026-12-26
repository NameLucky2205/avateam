<script setup lang="ts">
// Скорость команды по закрытым спринтам.
//
// Столбцы берём из снимка итога, а не пересчитываем по доске: после закрытия
// карточки продолжают жить, и пересчёт «как сейчас» дал бы цифру, по которой
// нельзя планировать следующий спринт.
//
// Среднее — по трём последним: по одному планировать рано, а по всей истории
// значит тянуть в план давно изменившийся состав команды.
import { computed } from 'vue';
import type { BoardResult } from '../api';
import { velocityBy } from './report-labels';
import { t } from '@/i18n';

const props = defineProps<{ results: BoardResult[] }>();

const AVERAGE_OVER = 3;

/*
 * Единица — очки, если их ставили хоть в одном спринте, иначе задачи: «в
 * среднем 0 оч. за спринт» при сотнях закрытых задач было неправдой — очков
 * просто никто не ставит (жучок №166, report-labels.velocityBy).
 */
const velocity = computed(() => velocityBy(props.results));

// Слева направо — от старых к свежим: так читается история.
const ordered = computed(() =>
  props.results.map((r, i) => ({ ...r, ...velocity.value.values[i]! })).reverse()
);

const max = computed<number>(
  () => Math.max(1, ...ordered.value.map((r) => Math.max(r.done, r.planned)))
);

const average = computed<number>(() => {
  const last = velocity.value.values.slice(0, AVERAGE_OVER);
  if (last.length === 0) return 0;
  return Math.round((last.reduce((a, r) => a + r.done, 0) / last.length) * 10) / 10;
});

// Sprint Goal Success Rate: только спринты, где отметка вообще ставилась.
const goalStats = computed<{ done: number; total: number } | null>(() => {
  const marked = props.results.filter((r) => r.goalAchieved !== null && r.goalAchieved !== undefined);
  if (marked.length === 0) return null;
  return { done: marked.filter((r) => r.goalAchieved === true).length, total: marked.length };
});
</script>

<template>
  <!--
    Пустота объясняется, а не прячется.

    Без закрытых спринтов раздел просто исчезал: человек видел пробел между
    блоками и не мог понять, сломалось ли оно, закрыто ли что-нибудь вообще и
    почему у соседней доски «Скорость» есть, а тут нет.
  -->
  <section
    v-if="results.length === 0"
    class="rounded-lg border border-dashed border-border bg-background p-3 text-sm text-muted-foreground"
  >
    <span class="font-semibold text-foreground">{{ t('Скорость команды') }}</span> {{ t('— считается по закрытым спринтам: сколько очков команда довела до конца. Закрытых спринтов пока нет, поэтому считать не по чему. Закройте спринт кнопкой «Закрыть спринт» — его итог зафиксируется и появится здесь.') }} </section>

  <section v-else class="rounded-lg border border-border bg-background p-3">
    <div class="mb-2 flex flex-wrap items-baseline gap-x-2 text-sm">
      <span class="font-semibold">{{ t('Скорость команды') }}</span>
      <span class="text-muted-foreground"> {{ t('в среднем') }} {{ average }} {{ velocity.unit }} {{ t('за спринт') }}<template v-if="results.length < AVERAGE_OVER"> {{ t('— всего по') }} {{ results.length }} {{ t('закрытому спринту, для планирования этого мало') }}</template>
      </span>
      <span v-if="goalStats" class="text-muted-foreground"> {{ t('· цель достигнута в') }} {{ goalStats.done }} {{ t('из') }} {{ goalStats.total }}
        ({{ Math.round((goalStats.done / goalStats.total) * 100) }}%)
      </span>
    </div>

    <!-- Столбик — в дорожке flex-1 с определённой высотой. Было: процентная
         высота считалась от колонки без высоты (items-end не растягивает), и
         любой спринт рисовался полоской в 2 px — «84 из 84» выглядело нулём
         (GitLab #141). -->
    <div class="flex items-stretch gap-2" style="height: 5rem">
      <div
        v-for="r in ordered"
        :key="r.boardId"
        class="flex min-w-0 flex-1 flex-col items-center gap-1"
        :title="t('{v0}: закрыто {v1} из {v2} {v3}', { v0: r.name, v1: r.done, v2: r.planned, v3: velocity.unit })"
      >
        <span class="text-[11px] tabular-nums text-muted-foreground">{{ r.done }}</span>
        <div class="flex min-h-0 w-full flex-1 items-end">
          <div
            class="relative w-full"
            :style="{ height: `${(r.planned / max) * 100}%`, minHeight: '2px' }"
          >
            <div class="absolute inset-0 rounded-sm bg-muted"></div>
            <div
              class="absolute inset-x-0 bottom-0 rounded-sm bg-primary"
              :style="{ height: r.planned > 0 ? `${(r.done / r.planned) * 100}%` : '0%' }"
            ></div>
          </div>
        </div>
      </div>
    </div>

    <div class="mt-1 flex gap-2">
      <span
        v-for="r in ordered"
        :key="r.boardId"
        class="min-w-0 flex-1 truncate text-center text-[11px] text-muted-foreground"
      >{{ r.name }}</span>
    </div>
  </section>
</template>
