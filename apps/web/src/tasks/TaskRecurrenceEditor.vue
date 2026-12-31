<script setup lang="ts">
import { ref, watch } from 'vue';
import { api, type RecordFull } from '../api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import { t } from '@/i18n';
const props = defineProps<{ recordId: number; value: unknown; disabled?: boolean }>();
const emit = defineEmits<{ (event: 'saved', record: RecordFull): void }>();
const freq = ref('none');
const interval = ref(1);
const weekdays = ref<number[]>([]);
const monthDay = ref<number | ''>('');
const until = ref('');
const count = ref<number | ''>('');
const fromCompletion = ref(false);
const busy = ref(false);
const DAYS = [{ id: 1, name: t('Пн') }, { id: 2, name: t('Вт') }, { id: 3, name: t('Ср') }, { id: 4, name: t('Чт') }, { id: 5, name: t('Пт') }, { id: 6, name: t('Сб') }, { id: 0, name: t('Вс') }];
watch(() => props.value, (value) => {
  const rule = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  freq.value = typeof rule.freq === 'string' ? rule.freq : 'none';
  interval.value = typeof rule.interval === 'number' ? rule.interval : 1;
  weekdays.value = Array.isArray(rule.weekdays) ? rule.weekdays.filter((day): day is number => typeof day === 'number') : [];
  monthDay.value = typeof rule.monthDay === 'number' ? rule.monthDay : '';
  until.value = typeof rule.until === 'string' ? rule.until : '';
  count.value = typeof rule.count === 'number' ? rule.count : '';
  fromCompletion.value = rule.fromCompletion === true;
}, { immediate: true });
function toggleDay(day: number): void {
  weekdays.value = weekdays.value.includes(day) ? weekdays.value.filter((value) => value !== day) : [...weekdays.value, day];
}
async function save(): Promise<void> {
  if (busy.value || props.disabled) return;
  if (freq.value !== 'none' && (!Number.isInteger(interval.value) || interval.value < 1 || interval.value > 1000)) {
    toast.error(t('Интервал должен быть целым числом от 1 до 1000')); return;
  }
  if (monthDay.value !== '' && (!Number.isInteger(monthDay.value) || monthDay.value < 1 || monthDay.value > 31)) {
    toast.error(t('Число месяца — от 1 до 31')); return;
  }
  if (count.value !== '' && (!Number.isInteger(count.value) || count.value < 1 || count.value > 10000)) {
    toast.error(t('Количество появлений — от 1 до 10000')); return;
  }
  const recurrence = freq.value === 'none' ? null : {
    freq: freq.value, interval: interval.value,
    ...(freq.value === 'weekly' && weekdays.value.length ? { weekdays: weekdays.value } : {}),
    ...(freq.value === 'monthly' && monthDay.value !== '' ? { monthDay: monthDay.value } : {}),
    ...(until.value ? { until: until.value } : {}),
    ...(count.value !== '' ? { count: count.value, occurrence: 1 } : {}),
    ...(fromCompletion.value ? { fromCompletion: true } : {}),
  };
  busy.value = true;
  try { emit('saved', await api.updateRecord(props.recordId, { data: { recurrence } })); toast.success(t('Правило повтора сохранено')); }
  catch (e) { toast.error(e instanceof Error ? e.message : t('Не удалось сохранить повтор')); }
  finally { busy.value = false; }
}
</script>

<template>
  <fieldset class="space-y-2" :disabled="disabled || busy">
    <legend class="mb-1 text-sm font-medium">{{ t('Повтор задачи') }}</legend>
    <div class="space-y-1 text-xs text-muted-foreground">
      <span>{{ t('Период') }}</span>
      <Select
        :model-value="freq"
        :disabled="disabled || busy"
        @update:model-value="(v) => { if (v != null) freq = String(v); }"
      >
        <SelectTrigger class="text-foreground" :aria-label="t('Период')">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">{{ t('Не повторять') }}</SelectItem>
          <SelectItem value="daily">{{ t('Каждый день') }}</SelectItem>
          <SelectItem value="weekly">{{ t('Каждую неделю') }}</SelectItem>
          <SelectItem value="monthly">{{ t('Каждый месяц') }}</SelectItem>
          <SelectItem value="yearly">{{ t('Каждый год') }}</SelectItem>
        </SelectContent>
      </Select>
    </div>
    <template v-if="freq !== 'none'">
      <label class="block text-xs text-muted-foreground">{{ t('Каждый N-й период') }}<Input v-model.number="interval" type="number" min="1" max="1000" /></label>
      <div v-if="freq === 'weekly'" class="flex flex-wrap gap-1" :aria-label="t('Дни недели')"><Button v-for="day in DAYS" :key="day.id" type="button" variant="outline" size="xs" :selected="weekdays.includes(day.id)" :aria-pressed="weekdays.includes(day.id)" class="h-auto px-2 py-1 text-xs" @click="toggleDay(day.id)">{{ day.name }}</Button></div>
      <label v-if="freq === 'monthly'" class="block text-xs text-muted-foreground">{{ fromCompletion ? t('Число месяца (пусто — как у даты завершения)') : t('Число месяца (пусто — как у исходного срока)') }}<Input v-model.number="monthDay" type="number" min="1" max="31" /></label>
      <label class="flex items-center gap-2 text-xs"><input v-model="fromCompletion" type="checkbox" />{{ t('Отсчитывать период от даты завершения') }}</label>
      <label class="block text-xs text-muted-foreground">{{ t('Повторять до даты включительно') }}<Input v-model="until" type="date" /></label>
      <label class="block text-xs text-muted-foreground">{{ t('Всего появлений, включая эту задачу') }}<Input v-model.number="count" type="number" min="1" max="10000" :placeholder="t('Без ограничения')" /></label>
    </template>
    <Button size="sm" variant="outline" :disabled="disabled || busy" @click="save">{{ busy ? t('Сохранение…') : t('Сохранить повтор') }}</Button>
  </fieldset>
</template>
