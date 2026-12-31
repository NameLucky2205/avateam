<script setup lang="ts">
// «Скорость по спринтам»: столбики, темп идущего спринта и пояснение, если считаем задачами.
import { computed } from 'vue';
import type { ReportMain } from '../api/dev-reports';
import ReportBars from './ReportBars.vue';
import ReportBlock from './ReportBlock.vue';
import { paceText, speedBars, speedNote, spanText, type ReportPick } from './report-main-view';
import { t } from '@/i18n';

const props = defineProps<{ main: ReportMain }>();
const emit = defineEmits<{ pick: [pick: ReportPick] }>();
const notes = computed(() => [paceText(props.main), props.main.speed && speedNote(props.main.speed)].filter(Boolean).join(' '));
</script>

<template>
  <ReportBlock
    :title="main.mode === 'sprints' ? t('Скорость по спринтам') : t('Скорость по неделям')" data-test="report-speed"
    :hint="main.speed?.unit === 'points' ? t('очки, сделано') : t('задачи, сделано')"
  >
    <ReportBars
      :bars="speedBars(main)" :what="t('сделано')" :empty="t('За {v0} ничего не закрыли.', { v0: spanText(main.mode, main.periods.length) })"
      @pick="(b) => emit('pick', { title: t('{v0}: сделано', { v0: b.title }), ids: b.ids })"
    />
    <p class="px-4 pb-4 pt-3 text-[13px] text-muted-foreground" data-test="report-speed-note">{{ notes || t('Серый столбик — то, что ещё идёт.') }}</p>
  </ReportBlock>
</template>
