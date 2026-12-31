<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ReportRow, ReportChartType, ReportMetricKind } from '../api';
import { BarChart3 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { chartDrillRequest, type ChartDrillRequest } from './chart-drill';
import { formatMoney, formatNumber, t } from '@/i18n';

// Самостоятельный визуальный компонент: рисует данные отчёта своими SVG
// (без графических библиотек). Поддерживает 4 типа: bar / pie / line / table.
const props = defineProps<{
  rows: ReportRow[];
  type: ReportChartType;
  metricLabel: string;
  /** Итог метрики по всей выборке с сервера (result.total). */
  total?: number;
  /** Вид агрегата метрики — определяет аддитивность (count/sum vs avg/min/max). */
  agg?: ReportMetricKind;
  /** Полное число записей для круговой диаграммы с усечённым списком непересекающихся групп. */
  pieTotal?: number;
  /** Провал в записи по клику (конструктор). Без него график только показывает. */
  drillable?: boolean;
  /** Подпись оси строк — заголовок диалога с записями. */
  rowsTitle?: string;
}>();
const emit = defineEmits<{ (e: 'drill', req: ChartDrillRequest): void }>();

// ---- провал в записи (GitLab #95) ----
function canDrill(row: ReportRow): boolean {
  return Boolean(props.drillable) && chartDrillRequest(row, '') != null;
}
function drill(row: ReportRow): void {
  if (!props.drillable) return;
  const req = chartDrillRequest(row, props.rowsTitle ?? '');
  if (req) emit('drill', req);
}

// ---- форматирование чисел с учётом локали ----
/** null — в группе нет значений: прочерк честнее нуля. */
function fmt(n: number | null): string {
  return n == null ? '—' : formatNumber(n, { maximumFractionDigits: 2 });
}
function pct(n: number): string {
  return `${Math.round(n * 10) / 10}%`;
}

// ---- приятная палитра для сегментов/строк ----
const PALETTE = [
  // ДС v3 · шаг 6в: категориальная палитра графиков — токены --color-data-1…8 (light/dark/HC).
  'var(--color-data-1)', 'var(--color-data-2)', 'var(--color-data-3)', 'var(--color-data-4)', 'var(--color-data-5)', 'var(--color-data-6)', 'var(--color-data-7)', 'var(--color-data-8)',
];
const SAFE_CSS_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
function colorAt(row: ReportRow, index: number): string {
  const trimmed = row.color?.trim();
  if (trimmed && SAFE_CSS_COLOR_RE.test(trimmed)) return trimmed;
  return PALETTE[index % PALETTE.length] ?? 'var(--primary)';
}
function labelOf(row: ReportRow): string {
  const l = (row.label ?? '').trim();
  return l || t('— без значения —');
}

function pointLabel(row: ReportRow): string {
  if (row.recordCount == null) return `${labelOf(row)} · ${fmt(row.value)}`;
  const val = row.value == null ? '—' : formatMoney(row.value, { maximumFractionDigits: 2 }).replace(/\u00a0(?=[^\d])/g, ' ');
  return `${labelOf(row)} · ${val} · ${t('сделок {v0}', { v0: row.recordCount })}`;
}

const isEmpty = computed<boolean>(() => props.rows.length === 0);
const isAdditive = computed<boolean>(() => props.agg == null || props.agg === 'count' || props.agg === 'sum');
const shown = computed(() => props.rows.reduce((acc, r) => acc + (r.value || 0), 0));
const remainder = computed(() => isAdditive.value && props.type === 'pie' && props.pieTotal != null
  ? Math.max(0, props.pieTotal - shown.value) : 0);
const shareDenom = computed(() => shown.value + remainder.value);
const displayTotal = computed<number | null>(() => {
  if (props.total != null && Number.isFinite(props.total)) return props.total;
  return isAdditive.value ? shareDenom.value : null;
});
const maxValue = computed<number>(() => {
  const vals = props.rows.map((r) => r.value || 0);
  return vals.length ? Math.max(...vals, 0) : 0;
});

const barValueMinWidth = computed<string>(() => {
  const maxLen = props.rows.reduce((max, row) => Math.max(max, fmt(row.value).length), 0);
  // Колонка значения расширяется по самому длинному числу одинаково для всех
  // строк (#761): фиксированный w-20 обрезал «123 456 789 012» краем карточки.
  return `max(5rem, ${maxLen + 1}ch)`;
});

// доля строки в общем итоге (только для аддитивных метрик count/sum)
function share(row: ReportRow): number {
  if (!isAdditive.value || shareDenom.value <= 0 || row.value == null) return 0;
  return (row.value / shareDenom.value) * 100;
}

// ширина бара в процентах от максимума (минимум для читаемости ненулевых)
function barWidth(row: ReportRow): number {
  if (maxValue.value <= 0) return 0;
  const ratio = (row.value || 0) / maxValue.value;
  if (ratio <= 0) return 0;
  return Math.max(2, Math.round(ratio * 100));
}

// ---- hover-подсветка строк/сегментов ----
const hovered = ref<number | null>(null);

// =================== PIE ===================
interface PieSlice {
  index: number;
  row: ReportRow;
  path: string;
  color: string;
  share: number;
}
const PIE_R = 80;
const PIE_INNER_R = 50; // просторный внутренний круг, чтобы длинные суммы (52 396 000) имели запас >= 8px по бокам
const PIE_C = 100; // центр

const pieCenterLabel = computed<string>(() => {
  if (props.agg === 'avg') return t('Среднее');
  if (props.agg === 'min') return t('Минимум');
  if (props.agg === 'max') return t('Максимум');
  return t('Всего');
});
const pieCenterLabelFontSize = computed<number>(() => (pieCenterLabel.value.length > 6 ? 10 : 12));
const pieTotalText = computed<string>(() => fmt(displayTotal.value));
const pieTotalFontSize = computed<number>(() => {
  const len = pieTotalText.value.length;
  if (len > 11) return 9.5;
  if (len > 9) return 11;
  if (len > 7) return 12.5;
  return 14;
});

function polar(angleDeg: number, r: number): { x: number; y: number } {
  const a = ((angleDeg - 90) * Math.PI) / 180;
  return { x: PIE_C + r * Math.cos(a), y: PIE_C + r * Math.sin(a) };
}

const pieSlices = computed<PieSlice[]>(() => {
  const positive = props.rows.filter((r) => (r.value || 0) > 0);
  const sum = positive.reduce((acc, r) => acc + (r.value ?? 0), remainder.value);
  if (sum <= 0) return [];
  // частный случай: один сегмент = полный круг (path из двух полудуг)
  if (positive.length === 1 && !remainder.value) {
    const only = positive[0];
    if (!only) return [];
    const idx = props.rows.indexOf(only);
    const top = polar(0, PIE_R);
    const bottom = polar(180, PIE_R);
    const path = `M ${PIE_C} ${PIE_C} L ${top.x} ${top.y} A ${PIE_R} ${PIE_R} 0 1 1 ${bottom.x} ${bottom.y} A ${PIE_R} ${PIE_R} 0 1 1 ${top.x} ${top.y} Z`;
    return [{ index: idx, row: only, path, color: colorAt(only, idx), share: 100 }];
  }
  const slices: PieSlice[] = [];
  let angle = 0;
  for (const row of positive) {
    const idx = props.rows.indexOf(row);
    const frac = (row.value ?? 0) / sum;
    const start = angle;
    const end = angle + frac * 360;
    angle = end;
    const p1 = polar(start, PIE_R);
    const p2 = polar(end, PIE_R);
    const largeArc = end - start > 180 ? 1 : 0;
    const path = `M ${PIE_C} ${PIE_C} L ${p1.x} ${p1.y} A ${PIE_R} ${PIE_R} 0 ${largeArc} 1 ${p2.x} ${p2.y} Z`;
    slices.push({ index: idx, row, path, color: colorAt(row, idx), share: frac * 100 });
  }
  return slices;
});

// =================== LINE ===================
const LINE_W = 640;
const LINE_H = 224;
const LINE_PAD = { top: 18, right: 20, bottom: 34, left: 20 };
const lineMidY = LINE_PAD.top + (LINE_H - LINE_PAD.top - LINE_PAD.bottom) / 2;
const lineBaseY = LINE_H - LINE_PAD.bottom;

interface LinePoint {
  x: number;
  y: number;
  row: ReportRow;
  index: number;
}
interface LineTick {
  index: number;
  x: number;
  label: string;
  fullLabel: string;
  anchor: 'start' | 'middle' | 'end';
}
const AXIS_CHAR_PX = 8; // консервативная ширина символа кириллицы при font-size=12 (экран + Print/PDF)
const AXIS_MIN_GAP_PX = 16; // минимальный визуальный зазор между подписями в координатах SVG
const AXIS_MIN_DX_PX = 95; // минимальное расстояние между центрами/точками соседних подписей (SVG px)

function shortAxisLabel(text: string, maxLen = 14): string {
  return text.length > maxLen ? `${text.slice(0, maxLen - 1).trimEnd()}…` : text;
}
function tickBounds(tick: LineTick): { left: number; right: number } {
  const width = Math.max(tick.label.length * AXIS_CHAR_PX, 24);
  if (tick.anchor === 'start') return { left: tick.x, right: tick.x + width };
  if (tick.anchor === 'end') return { left: tick.x - width, right: tick.x };
  return { left: tick.x - width / 2, right: tick.x + width / 2 };
}
function ticksFitWithoutCollision(ticks: LineTick[]): boolean {
  for (let i = 1; i < ticks.length; i++) {
    const prev = ticks[i - 1]!;
    const curr = ticks[i]!;
    if (curr.x - prev.x < AXIS_MIN_DX_PX) return false;
    if (tickBounds(prev).right + AXIS_MIN_GAP_PX > tickBounds(curr).left) return false;
  }
  return true;
}
const lineNumericValues = computed<number[]>(() =>
  props.rows
    .map((r) => r.value)
    .filter((v): v is number => v != null && Number.isFinite(v)),
);
const lineDataMin = computed<number | null>(() =>
  lineNumericValues.value.length ? Math.min(...lineNumericValues.value) : null,
);
const lineDataMax = computed<number | null>(() =>
  lineNumericValues.value.length ? Math.max(...lineNumericValues.value) : null,
);
// Шкала Y линейного графика строится по [min, max] с учётом нуля (#760),
// чтобы отрицательные точки и линия всегда оставались внутри области SVG.
const lineScale = computed<{ min: number; max: number }>(() => {
  const vals = props.rows.map((r) => r.value ?? 0);
  if (!vals.length) return { min: 0, max: 0 };
  return {
    min: Math.min(...vals, 0),
    max: Math.max(...vals, 0),
  };
});
const lineHasNegative = computed<boolean>(() => lineScale.value.min < 0);
function lineValueToY(value: number): number {
  const innerH = LINE_H - LINE_PAD.top - LINE_PAD.bottom;
  const { min, max } = lineScale.value;
  const span = max - min;
  if (span <= 0) return lineBaseY;
  const ratio = (value - min) / span;
  return LINE_PAD.top + innerH - ratio * innerH;
}
const lineZeroY = computed<number>(() => lineValueToY(0));

const linePoints = computed<LinePoint[]>(() => {
  const rows = props.rows;
  if (rows.length === 0) return [];
  const innerW = LINE_W - LINE_PAD.left - LINE_PAD.right;
  const step = rows.length > 1 ? innerW / (rows.length - 1) : 0;
  return rows.map((row, i) => {
    const x = rows.length > 1 ? LINE_PAD.left + step * i : LINE_PAD.left + innerW / 2;
    const y = lineValueToY(row.value ?? 0);
    return { x, y, row, index: i };
  });
});
const lineTicks = computed<LineTick[]>(() => {
  const pts = linePoints.value;
  const n = pts.length;
  if (n === 0) return [];
  const makeTick = (idx: number, pos: number, totalCount: number): LineTick => {
    const pt = pts[idx]!;
    const fullLabel = labelOf(pt.row);
    const anchor: 'start' | 'middle' | 'end' =
      totalCount === 1 ? 'middle' : pos === 0 ? 'start' : pos === totalCount - 1 ? 'end' : 'middle';
    return {
      index: idx,
      x: pt.x,
      label: shortAxisLabel(fullLabel),
      fullLabel,
      anchor,
    };
  };
  if (n === 1) return [makeTick(0, 0, 1)];

  // Подбираем максимальное число равномерно распределённых подписей (до 5),
  // при котором ни одна пара соседних подписей не сталкивается (C2C-02).
  const maxCandidates = Math.min(n, 5);
  for (let count = maxCandidates; count >= 2; count--) {
    const picked = new Set<number>();
    if (count === n) {
      for (let i = 0; i < n; i++) picked.add(i);
    } else {
      for (let j = 0; j < count; j++) {
        picked.add(Math.round(((n - 1) * j) / (count - 1)));
      }
    }
    const indices = [...picked].sort((a, b) => a - b);
    const ticks = indices.map((idx, pos) => makeTick(idx, pos, indices.length));
    if (ticksFitWithoutCollision(ticks)) return ticks;
  }

  return [makeTick(0, 0, 2), makeTick(n - 1, 1, 2)];
});
const linePolyline = computed<string>(() =>
  linePoints.value.map((p) => `${p.x},${p.y}`).join(' '),
);
const lineArea = computed<string>(() => {
  const pts = linePoints.value;
  if (pts.length === 0) return '';
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (!first || !last) return '';
  const top = pts.map((p) => `${p.x},${p.y}`).join(' L ');
  const zeroY = lineZeroY.value;
  return `M ${first.x},${zeroY} L ${top} L ${last.x},${zeroY} Z`;
});
</script>

<template>
  <!-- ===== Пустые данные ===== -->
  <div
    v-if="isEmpty"
    class="grid place-items-center rounded-xl border border-dashed border-border px-6 py-14 text-center"
  >
    <span class="mb-3 grid size-12 place-items-center rounded-full bg-muted text-muted-foreground">
      <BarChart3 class="size-6" />
    </span>
    <p class="text-sm font-medium text-foreground">{{ t('Нет данных') }}</p>
    <p class="mt-1 max-w-xs text-xs text-muted-foreground"> {{ t('По выбранным параметрам не нашлось ни одной записи. Измените измерение, метрику или тип объекта.') }} </p>
  </div>

  <template v-else>
    <!-- ======================= BAR ======================= -->
    <div v-if="type === 'bar'" class="max-h-[480px] space-y-1 overflow-y-auto pr-1">
      <div
        v-for="(row, i) in rows"
        :key="i"
        class="group grid grid-cols-[minmax(6rem,11rem)_minmax(3rem,1fr)_auto] items-center gap-3 rounded-md px-2 py-1.5 transition-colors motion-hover hover:bg-row-hover"
        :class="{ 'cursor-pointer': canDrill(row) }"
        :title="isAdditive ? `${labelOf(row)}: ${fmt(row.value)} (${pct(share(row))})` : `${labelOf(row)}: ${fmt(row.value)}`"
        :role="canDrill(row) ? 'button' : undefined"
        :tabindex="canDrill(row) ? 0 : undefined"
        @mouseenter="hovered = i"
        @mouseleave="hovered = null"
        @click="drill(row)"
        @keydown.enter.prevent="drill(row)"
        @keydown.space.prevent="drill(row)"
      >
        <span class="truncate text-right text-xs font-medium text-foreground" :title="labelOf(row)">
          {{ labelOf(row) }}
        </span>
        <div class="h-6 overflow-hidden rounded-md bg-muted/50">
          <div
            class="flex h-full items-center rounded-md transition-[width,opacity] motion-expand"
            :style="{ width: barWidth(row) + '%', background: colorAt(row, i), opacity: hovered === null || hovered === i ? 1 : 0.55 }"
          ></div>
        </div>
        <span
          data-bar-value
          class="shrink-0 whitespace-nowrap text-right text-xs font-semibold tabular-nums text-foreground"
          :style="{ minWidth: barValueMinWidth }"
          :title="fmt(row.value)"
        >
          {{ fmt(row.value) }}
        </span>
      </div>
    </div>

    <!-- ======================= PIE ======================= -->
    <div v-else-if="type === 'pie'" class="flex flex-col items-center gap-6 sm:flex-row sm:items-start">
      <svg data-chart-kind="pie" viewBox="0 0 200 200" class="size-52 shrink-0" role="img" :aria-label="metricLabel">
        <circle v-if="remainder" :cx="PIE_C" :cy="PIE_C" :r="PIE_R" fill="var(--muted-foreground)" fill-opacity="0.3" />
        <!-- Секторы — для мыши; с клавиатуры в разрез ведёт легенда справа
             (у неё role="button"), а сама диаграмма для чтеца — одна картинка. -->
        <g>
          <path
            v-for="s in pieSlices"
            :key="s.index"
            :d="s.path"
            :fill="s.color"
            stroke="var(--card)"
            stroke-width="2"
            class="origin-center transition-[opacity,transform] motion-hover"
            :class="{ 'cursor-pointer': canDrill(s.row) }"
            :role="canDrill(s.row) ? 'button' : undefined"
            :tabindex="canDrill(s.row) ? 0 : undefined"
            :aria-label="isAdditive ? `${labelOf(s.row)}: ${fmt(s.row.value)} (${pct(s.share)})` : `${labelOf(s.row)}: ${fmt(s.row.value)}`"
            :style="{ opacity: hovered === null || hovered === s.index ? 1 : 0.45, transform: hovered === s.index ? 'scale(1.04)' : 'scale(1)' }"
            @mouseenter="hovered = s.index"
            @mouseleave="hovered = null"
            @keydown.enter.prevent="drill(s.row)"
            @keydown.space.prevent="drill(s.row)"
            @click="drill(s.row)"
          >
            <title>{{ isAdditive ? `${labelOf(s.row)}: ${fmt(s.row.value)} (${pct(s.share)})` : `${labelOf(s.row)}: ${fmt(s.row.value)}` }}</title>
          </path>
        </g>
        <!-- центр-дырка для donut-эффекта -->
        <circle :cx="PIE_C" :cy="PIE_C" :r="PIE_INNER_R" fill="var(--card)" />
        <text
          data-pie-label
          x="100"
          y="92"
          text-anchor="middle"
          fill="var(--muted-foreground)"
          :font-size="pieCenterLabelFontSize"
          font-weight="500"
          style="text-transform: uppercase; letter-spacing: 0.04em;"
        >{{ pieCenterLabel }}</text>
        <text
          data-pie-total
          x="100"
          y="112"
          text-anchor="middle"
          fill="var(--foreground)"
          :font-size="pieTotalFontSize"
          font-weight="700"
          style="font-variant-numeric: tabular-nums;"
        >{{ pieTotalText }}</text>
      </svg>

      <!-- легенда: вмещает 8–10 строк без обрезки 7-й строки пополам -->
      <ul class="max-h-[22rem] w-full flex-1 space-y-1 overflow-y-auto pr-1">
        <li
          v-for="(row, i) in rows"
          :key="i"
          class="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors motion-hover hover:bg-row-hover"
          :class="{ 'cursor-pointer': canDrill(row) }"
          :role="canDrill(row) ? 'button' : undefined"
          :tabindex="canDrill(row) ? 0 : undefined"
          @mouseenter="hovered = i"
          @mouseleave="hovered = null"
          @click="drill(row)"
          @keydown.enter.prevent="drill(row)"
          @keydown.space.prevent="drill(row)"
        >
          <span class="size-3 shrink-0 rounded-[3px]" :style="{ background: colorAt(row, i) }"></span>
          <span class="min-w-0 flex-1 truncate text-xs font-medium text-foreground" :title="labelOf(row)">{{ labelOf(row) }}</span>
          <span class="shrink-0 text-xs font-semibold tabular-nums text-foreground">{{ fmt(row.value) }}</span>
          <span v-if="isAdditive" class="w-14 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{{ pct(share(row)) }}</span>
        </li>
        <li v-if="remainder" class="flex items-center gap-2.5 px-2 py-1.5 text-xs text-muted-foreground">
          <span class="size-3 shrink-0 rounded-[3px] bg-muted-foreground/30"></span>
          <span class="flex-1">{{ t('В остальных группах') }}</span>
          <span class="font-semibold tabular-nums">{{ fmt(remainder) }}</span>
          <span class="w-14 text-right text-xs tabular-nums">{{ pct(remainder / shareDenom * 100) }}</span>
        </li>
      </ul>
    </div>

    <!-- ======================= LINE ======================= -->
    <div v-else-if="type === 'line'" class="space-y-2">
      <svg
        data-chart-kind="line"
        :viewBox="`0 0 ${LINE_W} ${LINE_H}`"
        class="block h-auto max-h-64 w-full"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        :aria-label="metricLabel"
      >
        <!-- горизонтальные направляющие -->
        <line :x1="LINE_PAD.left" :y1="LINE_PAD.top" :x2="LINE_W - LINE_PAD.right" :y2="LINE_PAD.top" stroke="var(--chart-grid)" stroke-width="1" stroke-dasharray="3 4" />
        <line :x1="LINE_PAD.left" :y1="lineMidY" :x2="LINE_W - LINE_PAD.right" :y2="lineMidY" stroke="var(--chart-grid)" stroke-width="1" stroke-dasharray="3 4" stroke-opacity="0.65" />
        <line :x1="LINE_PAD.left" :y1="lineBaseY" :x2="LINE_W - LINE_PAD.right" :y2="lineBaseY" stroke="var(--chart-grid)" stroke-width="1" />
        <line
          v-if="lineHasNegative"
          data-zero-line
          :x1="LINE_PAD.left"
          :y1="lineZeroY"
          :x2="LINE_W - LINE_PAD.right"
          :y2="lineZeroY"
          stroke="var(--muted-foreground)"
          stroke-width="1"
          stroke-opacity="0.5"
        />
        <!-- заливка под линией -->
        <path :d="lineArea" fill="var(--primary)" opacity="0.1" />
        <!-- сама линия -->
        <polyline :points="linePolyline" fill="none" stroke="var(--primary)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />
        <!-- подписи оси X (первая, промежуточные и последняя) -->
        <g>
          <line
            v-for="t in lineTicks"
            :key="`tick-${t.index}`"
            :x1="t.x"
            :y1="lineBaseY"
            :x2="t.x"
            :y2="lineBaseY + 4"
            stroke="var(--chart-grid)"
            stroke-width="1"
          />
          <text
            v-for="t in lineTicks"
            :key="`lbl-${t.index}`"
            :x="t.x"
            :y="LINE_H - 10"
            :text-anchor="t.anchor"
            fill="var(--muted-foreground)"
            font-size="12"
          >
            {{ t.label }}
            <title>{{ t.fullLabel }}</title>
          </text>
        </g>
        <!-- точки -->
        <!-- У точки и подписи под графиком общий переход к записям. -->
        <g>
          <circle
            v-for="p in linePoints"
            :key="p.index"
            :cx="p.x"
            :cy="p.y"
            :r="hovered === p.index ? 6 : 4"
            fill="var(--card)"
            stroke="var(--primary)"
            stroke-width="2.5"
            class="transition-[r] motion-hover"
            :role="canDrill(p.row) ? 'button' : undefined"
            :tabindex="canDrill(p.row) ? 0 : undefined"
            :aria-label="pointLabel(p.row)"
            :class="{ 'cursor-pointer': canDrill(p.row) }"
            @keydown.enter.prevent="drill(p.row)"
            @keydown.space.prevent="drill(p.row)"
            @mouseenter="hovered = p.index"
            @mouseleave="hovered = null"
            @click="drill(p.row)"
          >
            <title>{{ pointLabel(p.row) }}</title>
          </circle>
        </g>
      </svg>
      <div v-if="drillable && rows.some((row) => row.recordCount != null)" class="flex flex-wrap gap-2">
        <Button
          v-for="row in rows" :key="row.key" type="button"
          variant="secondary" size="xs"
          class="h-auto min-h-7 px-2 py-1 text-xs tabular-nums"
          @click="drill(row)"
        >{{ pointLabel(row) }}</Button>
      </div>
      <!-- сводка по шкале Y -->
      <div class="flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
        <span class="tabular-nums">{{ t('Точек:') }} {{ rows.length }}</span>
        <span class="flex shrink-0 items-center gap-3 tabular-nums">
          <span v-if="lineHasNegative" data-line-min>{{ t('Мин:') }} {{ fmt(lineDataMin) }}</span>
          <span data-line-max>{{ t('Макс:') }} {{ fmt(lineDataMax) }}</span>
        </span>
      </div>
    </div>

    <!-- ======================= TABLE ======================= -->
    <div v-else class="overflow-hidden rounded-xl border border-border">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b border-border bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <th class="px-3 py-2 font-semibold">{{ t('Значение') }}</th>
            <th class="px-3 py-2 text-right font-semibold">{{ metricLabel }}</th>
            <th v-if="isAdditive" class="w-20 px-3 py-2 text-right font-semibold">{{ t('Доля') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(row, i) in rows"
            :key="i"
            class="border-b border-border/60 transition-colors motion-hover last:border-0 hover:bg-row-hover"
            :class="{ 'cursor-pointer': canDrill(row) }"
            :tabindex="canDrill(row) ? 0 : undefined"
            @keydown.enter.self.prevent="drill(row)"
            @click="drill(row)"
          >
            <td class="px-3 py-2">
              <span class="flex items-center gap-2">
                <span class="size-2.5 shrink-0 rounded-full" :style="{ background: colorAt(row, i) }"></span>
                <span class="truncate font-medium text-foreground">{{ labelOf(row) }}</span>
              </span>
            </td>
            <td class="px-3 py-2 text-right font-semibold tabular-nums text-foreground">{{ fmt(row.value) }}</td>
            <td v-if="isAdditive" class="px-3 py-2 text-right tabular-nums text-muted-foreground">{{ pct(share(row)) }}</td>
          </tr>
        </tbody>
        <tfoot v-if="displayTotal != null">
          <tr class="bg-muted/30 font-semibold">
            <td class="px-3 py-2 text-foreground">{{ t('Итого') }}</td>
            <td class="px-3 py-2 text-right tabular-nums text-foreground">{{ fmt(displayTotal) }}</td>
            <td v-if="isAdditive" class="px-3 py-2 text-right tabular-nums text-muted-foreground">{{ shareDenom > 0 ? '100%' : '—' }}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  </template>
</template>
