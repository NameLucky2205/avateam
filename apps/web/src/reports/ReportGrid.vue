<script setup lang="ts">
import { computed } from 'vue';
import type { ReportPivot } from '../api';
import type { FormulaColumnResult } from './report-formulas';
import { AlertTriangle, Table as TableIcon } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { formatNumber, t } from '@/i18n';

// Сводная таблица: строки — первое измерение, колонки — второе.
//
// Числа приходят готовыми из runReport (GROUPING SETS), здесь НИЧЕГО не
// доагрегируется: итог строки для avg/min/max нельзя получить из ячеек, и
// пересчёт на клиенте молча испортил бы цифры.
const props = defineProps<{
  pivot: ReportPivot;
  metricLabel: string;
  /** Подписи осей для шапки (например «по статусу» / «по месяцам»). */
  rowsTitle: string;
  columnsTitle: string;
  /** Вычисляемые колонки — уже посчитанные в браузере (см. report-formulas). */
  formulas?: FormulaColumnResult[];
}>();

// Отдельным computed, чтобы шаблон не спотыкался об undefined.
const formulaCols = computed<FormulaColumnResult[]>(() => props.formulas ?? []);

// Вычисляемые колонки залипают справа ВМЕСТЕ с «Итого»: иначе колонка, ради
// которой формулу и писали, уезжает за горизонтальный скролл. Ширины фиксируем
// (иначе смещение не посчитать): итог — 5rem, каждая формула — 6rem.
const TOTAL_W_REM = 5;
const FORMULA_W_REM = 6;
function formulaRight(index: number): string {
  const fromRight = formulaCols.value.length - 1 - index;
  return `${TOTAL_W_REM + fromRight * FORMULA_W_REM}rem`;
}

/** Провал в записи: ключи групп (null — ось не сужаем) и подпись для диалога. */
export interface DrillRequest {
  rowKey: string | null;
  colKey: string | null;
  title: string;
}
const emit = defineEmits<{ (e: 'drill', req: DrillRequest): void }>();

function drillCell(rowIndex: number, colIndex: number): void {
  const row = props.pivot.rows[rowIndex];
  const col = props.pivot.columns[colIndex];
  if (!row || !col) return;
  emit('drill', {
    rowKey: row.key,
    colKey: col.key,
    title: `${props.rowsTitle}: ${row.label || '—'} · ${props.columnsTitle}: ${col.label || '—'}`,
  });
}

function drillRow(rowIndex: number): void {
  const row = props.pivot.rows[rowIndex];
  if (!row) return;
  emit('drill', { rowKey: row.key, colKey: null, title: `${props.rowsTitle}: ${row.label || '—'}` });
}

function drillColumn(colIndex: number): void {
  const col = props.pivot.columns[colIndex];
  if (!col) return;
  emit('drill', { rowKey: null, colKey: col.key, title: `${props.columnsTitle}: ${col.label || '—'}` });
}

function drillAll(): void {
  emit('drill', { rowKey: null, colKey: null, title: t('Все записи отчёта') });
}

// Кнопка внутри ячейки: сама ячейка держит фон (заливку/залипание), кнопка —
// клик и фокус. Так подсветка и обводка не спорят за одну коробку.
const CELL_BTN = 'block h-auto w-full rounded-none px-3 py-2 text-right [font-weight:inherit] tabular-nums '
  + 'hover:bg-foreground/5 active:bg-foreground/10 motion-safe:active:translate-y-0 focus-visible:focus-ring-inset';

function fmt(n: number | null): string {
  return n == null ? '—' : formatNumber(n, { maximumFractionDigits: 2 });
}

// Максимум по ячейкам — база для тепловой заливки. Отрицательные значения
// (min по полю с минусом) в заливке не участвуют: интенсивность от 0.
const maxCell = computed<number>(() => {
  let max = 0;
  for (const row of props.pivot.rows) {
    for (const v of row.values) {
      if (v != null && v > max) max = v;
    }
  }
  return max;
});

/** Фон ячейки: доля от максимума → прозрачность фирменного синего. */
function heat(v: number | null): Record<string, string> {
  if (v == null || v <= 0 || maxCell.value <= 0) return {};
  const share = v / maxCell.value;
  const pct = Math.round(4 + share * 24); // 4…28% — заливка не мешает читать цифру
  return { background: `color-mix(in oklab, var(--primary) ${pct}%, transparent)` };
}

const hasTruncation = computed<boolean>(
  () => props.pivot.truncatedRows > 0 || props.pivot.truncatedColumns > 0,
);

const truncationText = computed<string>(() => {
  const parts: string[] = [];
  const p = props.pivot;
  if (p.truncatedRows > 0) {
    parts.push(t('строк: показаны {v0} из {v1}', { v0: p.rows.length, v1: p.rows.length + p.truncatedRows }));
  }
  if (p.truncatedColumns > 0) {
    parts.push(t('колонок: показаны {v0} из {v1}', { v0: p.columns.length, v1: p.columns.length + p.truncatedColumns }));
  }
  return t('{v0}. Итог посчитан по всем данным, а не только по показанным.', { v0: parts.join(', ') });
});

const isEmpty = computed<boolean>(() => props.pivot.rows.length === 0 || props.pivot.columns.length === 0);
</script>

<template>
  <div
    v-if="isEmpty"
    class="grid place-items-center rounded-xl border border-dashed border-border px-6 py-14 text-center"
  >
    <span class="mb-3 grid size-12 place-items-center rounded-full bg-muted text-muted-foreground">
      <TableIcon class="size-6" />
    </span>
    <p class="text-sm font-medium text-foreground">{{ t('Нет данных') }}</p>
    <p class="mt-1 max-w-xs text-xs text-muted-foreground"> {{ t('По выбранным измерениям и фильтру записей не нашлось.') }} </p>
  </div>

  <div v-else class="space-y-2">
    <!-- Горизонтальная прокрутка живёт внутри рамки: страница не едет вбок. -->
    <div class="overflow-hidden rounded-xl border border-border">
      <div class="max-h-[560px] overflow-auto">
        <!-- border-separate: иначе границы залипающих ячеек не рисуются -->
        <table class="w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr class="text-left text-xs uppercase tracking-wide text-muted-foreground">
              <th
                scope="col"
                class="sticky left-0 top-0 z-40 min-w-[9rem] border-b border-r border-border bg-muted px-3 py-2 font-semibold"
              >
                {{ rowsTitle }}
              </th>
              <th
                v-for="(col, ci) in pivot.columns"
                :key="ci"
                scope="col"
                class="sticky top-0 z-20 whitespace-nowrap border-b border-border bg-table-header px-3 py-2 text-right font-semibold"
                :title="col.label"
              >
                <span class="inline-flex items-center gap-1.5">
                  <span
                    v-if="col.color"
                    class="size-2 shrink-0 rounded-full"
                    :style="{ background: col.color }"
                  ></span>
                  {{ col.label || '—' }}
                </span>
              </th>
              <th
                v-for="(f, fi) in formulaCols"
                :key="`fh${fi}`"
                scope="col"
                class="sticky top-0 z-30 w-24 whitespace-nowrap border-b border-l border-border bg-table-header px-3 py-2 text-right font-semibold"
                :class="f.error ? 'text-destructive' : 'text-primary'"
                :style="{ right: formulaRight(fi) }"
                :title="f.error || t('Вычисляемая колонка')"
              >
                <span class="inline-flex items-center justify-end gap-1">
                  <span>{{ f.name }}</span>
                  <AlertTriangle v-if="f.error" class="size-3.5 shrink-0" aria-hidden="true" />
                </span>
              </th>
              <th
                scope="col"
                class="sticky right-0 top-0 z-40 w-20 whitespace-nowrap border-b border-l border-border bg-muted px-3 py-2 text-right font-semibold text-foreground"
              > {{ t('Итого') }} </th>
            </tr>
          </thead>

          <tbody>
            <tr v-for="(row, ri) in pivot.rows" :key="ri" class="group">
              <th
                scope="row"
                class="sticky left-0 z-10 border-b border-r border-border/60 bg-card px-3 py-2 text-left font-medium text-foreground group-hover:bg-muted/40"
                :title="row.label"
              >
                <span class="flex items-center gap-2">
                  <span
                    v-if="row.color"
                    class="size-2.5 shrink-0 rounded-full"
                    :style="{ background: row.color }"
                  ></span>
                  <span class="truncate">{{ row.label || '—' }}</span>
                </span>
              </th>
              <td
                v-for="(v, ci) in row.values"
                :key="ci"
                class="border-b border-border/60 text-right tabular-nums"
                :class="[v == null ? 'text-muted-foreground/50 px-3 py-2' : 'text-foreground p-0']"
                :style="heat(v)"
              >
                <Button
                  v-if="v != null"
                  type="button"
                  variant="ghost"
                  :class="CELL_BTN"
                  :title="t('Показать записи: {v0} · {v1}', { v0: row.label, v1: pivot.columns[ci]?.label })"
                  @click="drillCell(ri, ci)"
                >
                  {{ fmt(v) }}
                </Button>
                <template v-else>{{ fmt(v) }}</template>
              </td>
              <td
                v-for="(f, fi) in formulaCols"
                :key="`fc${fi}`"
                class="sticky z-10 w-24 border-b border-l border-border/60 bg-card px-3 py-2 text-right tabular-nums group-hover:bg-muted/40"
                :class="f.values[ri] == null ? 'text-muted-foreground/50' : 'text-primary'"
                :style="{ right: formulaRight(fi) }"
              >
                {{ fmt(f.values[ri] ?? null) }}
              </td>
              <td
                class="sticky right-0 z-10 border-b border-l border-border bg-card p-0 text-right font-semibold tabular-nums text-foreground group-hover:bg-muted/40"
              >
                <Button
                  type="button"
                  variant="ghost"
                  :class="CELL_BTN"
                  :title="t('Показать все записи строки «{v0}»', { v0: row.label })"
                  @click="drillRow(ri)"
                >
                  {{ fmt(row.total) }}
                </Button>
              </td>
            </tr>
          </tbody>

          <tfoot>
            <tr class="font-semibold">
              <th
                scope="row"
                class="sticky bottom-0 left-0 z-30 border-r border-t border-border bg-muted px-3 py-2 text-left text-foreground"
              > {{ t('Итого') }} </th>
              <td
                v-for="(col, ci) in pivot.columns"
                :key="ci"
                class="sticky bottom-0 z-10 border-t border-border bg-muted p-0 text-right tabular-nums text-foreground"
              >
                <Button
                  type="button"
                  variant="ghost"
                  :class="CELL_BTN"
                  :title="t('Показать все записи колонки «{v0}»', { v0: col.label })"
                  @click="drillColumn(ci)"
                >
                  {{ fmt(col.total) }}
                </Button>
              </td>
              <td
                v-for="(f, fi) in formulaCols"
                :key="`ff${fi}`"
                class="sticky bottom-0 z-30 w-24 border-l border-t border-border bg-muted px-3 py-2 text-right tabular-nums text-muted-foreground/60"
                :style="{ right: formulaRight(fi) }"
                :title="t('У вычисляемой колонки нет итога: формула считается по строке')"
              >
                —
              </td>
              <td
                class="sticky bottom-0 right-0 z-30 border-l border-t border-border bg-muted p-0 text-right tabular-nums text-foreground"
              >
                <Button
                  type="button"
                  variant="ghost"
                  :class="CELL_BTN"
                  :title="t('Показать все записи отчёта')"
                  @click="drillAll"
                >
                  {{ fmt(pivot.grandTotal) }}
                </Button>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>

    <p class="px-1 text-xs text-muted-foreground">
      {{ metricLabel }} {{ t('· строки') }} {{ rowsTitle.toLowerCase() }} {{ t('· колонки') }} {{ columnsTitle.toLowerCase() }} {{ t('· клик по числу покажет записи под ним') }} </p>
    <p v-if="hasTruncation" class="px-1 text-xs text-status-warning-fg">
      {{ truncationText }}
    </p>
  </div>
</template>
