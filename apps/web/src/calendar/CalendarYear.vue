<script setup lang="ts">
import { computed } from 'vue';
import CalendarMiniMonth from './CalendarMiniMonth.vue';
import { t } from '@/i18n';

const props = defineProps<{ date: Date; eventDays: ReadonlySet<string>; timeZone: string }>();
const emit = defineEmits<{ (event: 'day', date: Date): void; (event: 'month', date: Date): void }>();
const months = computed(() => Array.from({ length: 12 }, (_, month) => new Date(props.date.getFullYear(), month, 1)));
</script>

<template>
  <div class="min-h-0 flex-1 overflow-auto" :aria-label="t('Календарь на год')" data-calendar-year>
    <div class="grid grid-cols-1 gap-x-8 gap-y-6 p-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
      <CalendarMiniMonth v-for="month in months" :key="month.getMonth()" :date="month" :event-days="eventDays" :time-zone="timeZone" @select="emit('day', $event)" @month="emit('month', $event)" />
    </div>
  </div>
</template>
