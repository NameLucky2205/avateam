<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { DataTagField, DataTagSummaryConfig, DataTagSummaryFn } from '../../api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Plus, Trash2 } from '@/components/icons';
import { SUMMARY_FNS, isNumericSubField, isValidKey, slugifyKey, summaryFnNeedsField } from './data-tag-helpers';
import { t } from '@/i18n';

const props = defineProps<{
  summaryConfig: DataTagSummaryConfig;
  fields: DataTagField[];
}>();
const emit = defineEmits<{ (e: 'commit', config: DataTagSummaryConfig): void }>();

interface SummaryRow {
  key: string;
  fn: DataTagSummaryFn;
  field: string;
}

const rows = ref<SummaryRow[]>(toRows(props.summaryConfig));

function toRows(config: DataTagSummaryConfig): SummaryRow[] {
  return Object.entries(config).map(([key, spec]) => ({
    key,
    fn: spec.fn,
    field: spec.field ?? '',
  }));
}

watch(
  () => props.summaryConfig,
  (next) => { rows.value = toRows(next); },
);

// Только числовые подполя пригодны как поле агрегации.
const numericFields = computed<DataTagField[]>(() => props.fields.filter(isNumericSubField));

function update(index: number, patch: Partial<SummaryRow>): void {
  rows.value = rows.value.map((r, i) => (i === index ? { ...r, ...patch } : r));
}

function setKey(index: number, raw: string): void {
  update(index, { key: slugifyKey(raw) });
}

function setFn(index: number, fn: DataTagSummaryFn): void {
  // count поле не требует — очищаем его, чтобы не сохранять лишнее.
  update(index, summaryFnNeedsField(fn) ? { fn } : { fn, field: '' });
}

function addRow(): void {
  rows.value = [...rows.value, { key: '', fn: 'sum', field: '' }];
}

function removeRow(index: number): void {
  rows.value = rows.value.filter((_, i) => i !== index);
  commit();
}

const duplicateKeys = computed<Set<string>>(() => {
  const seen = new Set<string>();
  const dups = new Set<string>();
  for (const r of rows.value) {
    if (!r.key) continue;
    if (seen.has(r.key)) dups.add(r.key);
    seen.add(r.key);
  }
  return dups;
});

function rowInvalid(row: SummaryRow): boolean {
  if (!row.key || !isValidKey(row.key)) return true;
  if (summaryFnNeedsField(row.fn) && !row.field) return true;
  return false;
}

function commit(): void {
  if (duplicateKeys.value.size) return;
  if (rows.value.some(rowInvalid)) return;
  const config: DataTagSummaryConfig = {};
  for (const r of rows.value) {
    config[r.key] = summaryFnNeedsField(r.fn) ? { fn: r.fn, field: r.field } : { fn: r.fn };
  }
  emit('commit', config);
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="flex items-center justify-between">
      <h4 class="text-sm font-semibold text-foreground">{{ t('Сводки') }}</h4>
      <Button variant="outline" size="sm" @click="addRow">
        <Plus class="size-4" /> {{ t('Сводка') }} </Button>
    </div>

    <ul class="flex flex-col gap-2">
      <li
        v-for="(row, i) in rows"
        :key="i"
        class="grid grid-cols-[1fr_minmax(8rem,12rem)_minmax(8rem,1fr)_auto] items-center gap-2"
      >
        <Input
          :model-value="row.key"
          :placeholder="t('ключ сводки')"
          class="h-9 font-mono text-xs"
          :class="(!isValidKey(row.key) && row.key) || duplicateKeys.has(row.key) ? 'border-destructive' : ''"
          @update:model-value="setKey(i, String($event))"
          @blur="commit"
        />
        <Select
          :model-value="row.fn"
          @update:model-value="setFn(i, $event as DataTagSummaryFn); commit()"
        >
          <SelectTrigger class="h-9"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem v-for="f in SUMMARY_FNS" :key="f.key" :value="f.key">{{ t(f.name) }}</SelectItem>
          </SelectContent>
        </Select>
        <Select
          v-if="summaryFnNeedsField(row.fn)"
          :model-value="row.field"
          @update:model-value="update(i, { field: String($event) }); commit()"
        >
          <SelectTrigger class="h-9" :class="!row.field ? 'border-destructive' : ''">
            <SelectValue :placeholder="t('поле')" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="f in numericFields" :key="f.key" :value="f.key">
              {{ f.label || f.key }}
            </SelectItem>
          </SelectContent>
        </Select>
        <span v-else class="text-xs text-muted-foreground">{{ t('все строки') }}</span>
        <Button
          variant="ghost"
          size="sm"
          class="text-muted-foreground hover:text-destructive"
          :aria-label="t('Удалить сводку')"
          @click="removeRow(i)"
        >
          <Trash2 class="size-4" />
        </Button>
      </li>
      <li v-if="!rows.length" class="rounded-md border border-dashed py-6 text-center text-sm text-muted-foreground"> {{ t('Сводок пока нет') }} </li>
    </ul>

    <p v-if="duplicateKeys.size" class="text-xs text-destructive">{{ t('Ключи сводок должны быть уникальными.') }}</p>
    <p v-if="!numericFields.length" class="text-xs text-muted-foreground"> {{ t('Для агрегаций sum/avg/min/max нужны числовые подполя (тип «Число» или «Деньги»).') }} </p>
  </div>
</template>
