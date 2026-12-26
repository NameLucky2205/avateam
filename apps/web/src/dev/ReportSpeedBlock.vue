<script setup lang="ts">
// «Скорость по спринтам»: столбики, темп идущего спринта и пояснение, если считаем задачами.
import { computed } from 'vue';
import type { ReportMain } from '../api/dev-reports';
import ReportBars from './ReportBars.vue';
import ReportBlock from './ReportBlock.vue';
import { paceText, speedBars, speedNote, spanText, type ReportPick } from './report-main-view';

const props = defineProps<{ main: ReportMain }>();
const emit = defineEmits<{ pick: [pick: ReportPick] }>();
const notes = computed(() => [paceText(props.main), props.main.speed && speedNote(props.main.speed)].filter(Boolean).join(' '));
</script>

<template>
  <ReportBlock
    :title="main.mode === 'sprints' ? 'Скорость по спринтам' : 'Скорость по неделям'" data-test="report-speed"
    :hint="main.speed?.unit === 'points' ? 'очки, сделано' : 'задачи, сделано'"
  >
    <ReportBars
      :bars="speedBars(main)" what="сделано" :empty="`За ${spanText(main.mode, main.periods.length)} ничего не закрыли.`"
      @pick="(b) => emit('pick', { title: `${b.title}: сделано`, ids: b.ids })"
    />
    <p class="px-4 pb-4 pt-3 text-[13px] text-muted-foreground" data-test="report-speed-note">{{ notes || 'Серый столбик — то, что ещё идёт.' }}</p>
  </ReportBlock>
</template>
