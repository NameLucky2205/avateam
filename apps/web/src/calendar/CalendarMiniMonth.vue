<script setup lang="ts">
import { computed } from 'vue';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { monthYearLabel } from './month-label';
import { ChevronLeft, ChevronRight } from '@/components/icons';
import { dayKey } from './calendar-utils';
import { isCalendarToday, isSameDay, monthDays } from './calendar-layout';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  date: Date;
  selected?: Date;
  eventDays?: ReadonlySet<string>;
  navigation?: boolean;
  timeZone: string;
}>();
const emit = defineEmits<{
  (event: 'select', day: Date): void;
  (event: 'shift', delta: 1 | -1): void;
  (event: 'month', date: Date): void;
}>();
const days = computed(() => monthDays(props.date));
const label = computed(() => monthYearLabel(props.date, Boolean(props.navigation)));
// Фиксированная неделя Пн–Вс (5–11 января 2026 UTC): Intl даёт однозначные
// однобуквенные подписи в любой локали («П В С Ч П С В» / «M T W T F S S»)
// без коллизии однобуквенных ключей i18n (GitLab #641).
const WEEKDAY_DATES = [5, 6, 7, 8, 9, 10, 11].map((day) => new Date(Date.UTC(2026, 0, day)));
const weekdays = computed<string[]>(() => {
  const locale = intlLocale();
  const fmt = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' });
  return WEEKDAY_DATES.map((d) => fmt.format(d).toLocaleUpperCase(locale));
});
const isToday = (day: Date): boolean => isCalendarToday(day, props.timeZone);
</script>

<template>
  <div class="min-w-0" data-calendar-mini-month>
    <div class="mb-2 flex items-center justify-between gap-1">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="h-auto rounded px-1 py-1 text-left text-xs font-semibold capitalize"
        :aria-label="t('Открыть {v0}', { v0: label.toLowerCase() })"
        @click="emit('month', date)"
      >{{ label }}</Button>
      <ButtonGroup v-if="navigation" :attached="false" :aria-label="t('Навигация мини-календаря')" class="gap-0.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          class="size-6 rounded text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :aria-label="t('Предыдущий месяц в мини-календаре')"
          @click="emit('shift', -1)"
        ><ChevronLeft class="size-3.5" /></Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          class="size-6 rounded text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :aria-label="t('Следующий месяц в мини-календаре')"
          @click="emit('shift', 1)"
        ><ChevronRight class="size-3.5" /></Button>
      </ButtonGroup>
    </div>
    <div class="grid grid-cols-7 text-center text-xs text-muted-foreground">
      <span v-for="(weekday, index) in weekdays" :key="index" class="pb-1.5" aria-hidden="true">{{ weekday }}</span>
      <Button
        v-for="day in days"
        :key="dayKey(day)"
        type="button"
        :variant="selected && isSameDay(day, selected) ? 'default' : 'ghost'"
        size="icon-xs"
        :selected="Boolean(selected && isSameDay(day, selected))"
        class="relative mx-auto mb-0.5 rounded-full p-0 text-xs font-normal tabular-nums"
        :class="selected && isSameDay(day, selected) ? 'font-semibold' : isToday(day) ? 'bg-primary/10 font-semibold text-primary' : day.getMonth() !== date.getMonth() ? 'bg-muted/30 text-muted-foreground' : 'text-foreground'"
        :aria-label="day.toLocaleDateString(intlLocale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })"
        :aria-current="isToday(day) ? 'date' : undefined"
        :aria-pressed="selected ? isSameDay(day, selected) : undefined"
        @click="emit('select', day)"
      >
        {{ day.getDate() }}
        <span v-if="eventDays?.has(dayKey(day))" class="absolute bottom-0.5 size-0.5 rounded-full bg-current" aria-hidden="true"></span>
      </Button>
    </div>
  </div>
</template>
