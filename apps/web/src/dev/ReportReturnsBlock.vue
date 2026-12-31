<script setup lang="ts">
// «Возвраты с проверки»: сколько раз задачи вернули на шаг раньше или открыли заново.
import { computed } from 'vue';
import type { ReportMain } from '../api/dev-reports';
import { Button } from '@/components/ui/button';
import ReportBars from './ReportBars.vue';
import ReportBlock from './ReportBlock.vue';
import { returnBars, spanText, type ReportPick } from './report-main-view';
import { t } from '@/i18n';

const props = defineProps<{ main: ReportMain }>();
const emit = defineEmits<{ pick: [pick: ReportPick] }>();
const sprints = computed(() => props.main.mode === 'sprints');
</script>

<template>
  <ReportBlock :title="t('Возвраты с проверки')" :hint="sprints ? t('раз за спринт') : t('раз за неделю')" data-test="report-returns">
    <ReportBars
      :bars="returnBars(main)" :what="t('возвратов')" :empty="t('За {v0} с проверки ничего не возвращали.', { v0: spanText(main.mode, main.periods.length) })"
      @pick="(b) => emit('pick', { title: t('{v0}: возвращали с проверки', { v0: b.title }), ids: b.ids })"
    />
    <div
      v-if="main.returns.byReason?.length"
      class="flex flex-wrap gap-1.5 px-4 pt-3"
      data-test="report-return-reasons"
    >
      <Button
        v-for="r in main.returns.byReason"
        :key="r.key"
        type="button"
        variant="secondary"
        size="xs"
        data-test="report-return-reason"
        class="h-auto min-h-6 gap-1 rounded-full border-border/80 bg-muted/50 px-2.5 py-0.5 text-xs font-normal text-foreground hover:border-primary/50 hover:bg-primary/10 active:bg-primary/15 motion-safe:active:translate-y-0"
        @click="emit('pick', { title: t('Возвраты: {v0}', { v0: r.label }), ids: r.ids })"
      >
        <span>{{ r.label }}</span>
        <span class="font-semibold tabular-nums text-muted-foreground">{{ r.count }}</span>
      </Button>
    </div>
    <p class="px-4 pb-4 pt-3 text-[13px] text-muted-foreground"> {{ t('Цель — не больше двух. Другим цветом —') }} {{ sprints ? t('спринты') : t('недели') }}{{ t(', где вышли за неё.') }} </p>
  </ReportBlock>
</template>
