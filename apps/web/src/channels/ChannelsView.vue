<script setup lang="ts">
// Рабочий раздел «Каналы» — журнал коммуникаций. Подключения и боты переехали
// в «Настройки → Каналы» (GitLab #295): журнал лишь ведёт туда администратора.
import type { DateRange } from '../overview/overview-range';
import CommunicationJournal from './CommunicationJournal.vue';

defineProps<{ teamId?: number | null; overviewWindow?: DateRange }>();
const emit = defineEmits<{ (e: 'open-record', recordId: number): void; (e: 'open-settings', screen: string): void }>();
</script>

<template>
  <div class="min-w-0">
    <CommunicationJournal :team-id="teamId" :overview-window="overviewWindow" @open-record="(id) => emit('open-record', id)" @open-settings="(screen) => emit('open-settings', screen)" />
  </div>
</template>
