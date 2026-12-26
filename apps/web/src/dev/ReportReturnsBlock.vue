<script setup lang="ts">
// «Возвраты с проверки»: сколько раз задачи вернули на шаг раньше или открыли заново.
import { computed } from 'vue';
import type { ReportMain } from '../api/dev-reports';
import { Button } from '@/components/ui/button';
import ReportBars from './ReportBars.vue';
import ReportBlock from './ReportBlock.vue';
import { returnBars, spanText, type ReportPick } from './report-main-view';

const props = defineProps<{ main: ReportMain }>();
const emit = defineEmits<{ pick: [pick: ReportPick] }>();
const sprints = computed(() => props.main.mode === 'sprints');
</script>

<template>
  <ReportBlock title="Возвраты с проверки" :hint="sprints ? 'раз за спринт' : 'раз за неделю'" data-test="report-returns">
    <ReportBars
      :bars="returnBars(main)" what="возвратов" :empty="`За ${spanText(main.mode, main.periods.length)} с проверки ничего не возвращали.`"
      @pick="(b) => emit('pick', { title: `${b.title}: возвращали с проверки`, ids: b.ids })"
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
        @click="emit('pick', { title: `Возвраты: ${r.label}`, ids: r.ids })"
      >
        <span>{{ r.label }}</span>
        <span class="font-semibold tabular-nums text-muted-foreground">{{ r.count }}</span>
      </Button>
    </div>
    <p class="px-4 pb-4 pt-3 text-[13px] text-muted-foreground">
      Цель — не больше двух. Другим цветом — {{ sprints ? 'спринты' : 'недели' }}, где вышли за неё.
    </p>
  </ReportBlock>
</template>
