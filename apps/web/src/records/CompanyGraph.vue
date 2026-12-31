<script setup lang="ts">
// «Структура» (Company-граф): радиальная визуализация связей записи своими руками
// на нативном SVG (без d3/vis). self-узел в центре, остальные раскладываются по
// группам-направлениям: родитель сверху, дети слева, сделки справа, связанные снизу.
// Рёбра — кривые Безье от центра к узлу, цвет/подпись по kind. Клик по узлу →
// emit('open', id) (родитель открывает запись в карточке).
//
// Координаты считаем сами (см. layout ниже): для каждой группы берём базовое
// направление (угол), раскладываем её узлы веером в пределах углового сектора на
// кольце, радиус которого растёт с числом узлов — так капсулы не накладываются.
import { computed, ref, watch } from 'vue';
import { api, type ContactGraph, type GraphNode, type GraphNodeKind } from '../api';
import { Loader2, Network, AlertTriangle } from '@/components/icons';
import {
  GRAPH_NODE_H, GRAPH_NODE_W, GRAPH_SELF_H, GRAPH_SELF_W, layoutCompanyGraph,
} from './company-graph-layout';
import { t as tr } from '@/i18n';

const props = defineProps<{
  recordId: number;
  /** Растёт, когда карточка что-то поменяла (подзадачу, связь, родителя). */
  revision?: number;
}>();
const emit = defineEmits<{ (e: 'open', id: number): void }>();

// ── состояние загрузки ──
const loading = ref(false);
const error = ref<string | null>(null);
const graph = ref<ContactGraph | null>(null);
let loadSeq = 0;

/** silent — перечитать, не стирая показанную схему (обновление после правки). */
async function load(id: number, silent = false): Promise<void> {
  const seq = ++loadSeq;
  loading.value = !silent;
  error.value = null;
  if (!silent) graph.value = null;
  try {
    const next = await api.contactGraph(id);
    if (seq !== loadSeq || id !== props.recordId) return;
    graph.value = next;
  } catch (e) {
    if (seq !== loadSeq || id !== props.recordId) return;
    error.value = (e as Error).message || tr('Не удалось загрузить граф');
  } finally {
    if (seq === loadSeq && id === props.recordId) loading.value = false;
  }
}

watch(() => props.recordId, (id) => { void load(id); }, { immediate: true });
// Созданная подзадача появлялась на схеме только после переключения вкладок
// («Нет связей» до того) — жучок №124.
watch(() => props.revision, () => { void load(props.recordId, true); });

// ── метаданные видов узлов/рёбер (подпись + цвет рамки/линии) ──
interface KindMeta {
  label: string;       // подпись группы / ребра
  border: string;      // цвет рамки капсулы
  fill: string;        // лёгкая заливка капсулы
  line: string;        // цвет ребра
  text: string;        // цвет текста подписи группы
}

// Узловые группы (kind узла). 'self' — особый, рисуется отдельно.
// Все цвета — через theme-aware CSS-переменные, чтобы светлая и тёмная темы сохраняли высокий контраст.
const NODE_META: Readonly<Record<Exclude<GraphNodeKind, 'self'>, KindMeta>> = {
  parent: {
    label: tr('Родитель'),
    border: 'var(--border)',
    fill: 'var(--card)',
    line: 'var(--muted-foreground)',
    text: 'var(--muted-foreground)',
  },
  child: {
    label: tr('Дочерние'),
    border: 'var(--success)',
    fill: 'color-mix(in srgb, var(--success) 10%, var(--card))',
    line: 'var(--success)',
    text: 'var(--tone-success-fg)',
  },
  deal: {
    label: tr('Сделки'),
    border: 'var(--warning)',
    fill: 'color-mix(in srgb, var(--warning) 10%, var(--card))',
    line: 'var(--warning)',
    text: 'var(--tone-warning-fg)',
  },
  linked: {
    label: tr('Связанные'),
    border: 'var(--primary)',
    fill: 'color-mix(in srgb, var(--primary) 10%, var(--card))',
    line: 'var(--primary)',
    text: 'var(--primary)',
  },
};

// Подпись ребра по его kind (приходит с бэка: parent/child/counterparty/rel/depends/blocks).
const EDGE_LABEL: Readonly<Record<string, string>> = {
  parent: tr('родитель'),
  child: tr('дочерняя'),
  counterparty: tr('контрагент'),
  works_at: tr('работает у'),
  project: tr('проект'),
  rel: tr('связана'),
  depends: tr('зависит'),
  blocks: tr('блокирует'),
};

// Цвет ребра по kind (counterparty → оранжевый как сделки и т.п.).
function edgeColor(kind: string): string {
  if (kind === 'parent') return NODE_META.parent.line;
  if (kind === 'child' || kind === 'project') return NODE_META.child.line;
  if (kind === 'counterparty') return NODE_META.deal.line;
  return NODE_META.linked.line; // rel/depends/blocks/прочее
}
function edgeLabel(kind: string): string {
  return EDGE_LABEL[kind] ?? kind;
}

// counterparty не было — центр «Структуры» контрагента подписывался ключом,
// а CSS uppercase делал из него «COUNTERPARTY» (GitLab #104).
const RU_TYPE_LABELS: Readonly<Record<string, string>> = {
  contact: tr('контакт'), company: tr('компания'), counterparty: tr('контрагент'), deal: tr('сделка'), task: tr('задача'),
  project: tr('проект'), ticket: tr('обращение'), contract: tr('договор'),
};
function typeLabel(key: string): string {
  return RU_TYPE_LABELS[key] ?? key;
}

function truncate(s: string, max: number): string {
  const t = (s ?? '').trim();
  if (!t) return tr('(без названия)');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

// ── геометрия раскладки ──
// Слоистая раскладка без наложений и верхней пустоты (см. company-graph-layout.ts).
const NODE_W = GRAPH_NODE_W;
const NODE_H = GRAPH_NODE_H;
const SELF_W = GRAPH_SELF_W;
const SELF_H = GRAPH_SELF_H;
const TEXT_PAD = 12;

interface PlacedNode {
  node: GraphNode;
  x: number;          // центр капсулы
  y: number;
  meta: KindMeta;
  edgeColor: string;
  edgeLabel: string;
  edgePath: string;   // кривая от self к узлу
  edgeMidX: number;   // позиция подписи ребра
  edgeMidY: number;
}

const selfNode = computed<GraphNode | null>(() => graph.value?.nodes.find((n) => n.kind === 'self') ?? null);

// Только связанные узлы (без self), сгруппированные по kind в фиксированном порядке.
const GROUP_ORDER: readonly Exclude<GraphNodeKind, 'self'>[] = ['parent', 'deal', 'child', 'linked'];

const layout = computed(() => {
  const g = graph.value;
  const self = selfNode.value;
  if (!g || !self) return null;
  return layoutCompanyGraph(self, g.nodes, g.edges);
});

const viewWidth = computed(() => layout.value?.viewWidth ?? 560);
const viewHeight = computed(() => layout.value?.viewHeight ?? 160);
const selfX = computed(() => layout.value?.selfX ?? 280);
const selfY = computed(() => layout.value?.selfY ?? 80);

const placed = computed<PlacedNode[]>(() => {
  const res = layout.value;
  if (!res) return [];
  return res.placed.map((p) => ({
    node: p.node,
    x: p.x,
    y: p.y,
    meta: NODE_META[p.kind],
    edgeColor: edgeColor(p.edgeKind),
    edgeLabel: edgeLabel(p.edgeKind),
    edgePath: p.edgePath,
    edgeMidX: p.edgeMidX,
    edgeMidY: p.edgeMidY,
  }));
});

function clipId(suffix: string | number): string {
  return `cg-clip-${props.recordId}-${suffix}`;
}

// Пустой граф = есть только self (нет связей).
const isEmpty = computed<boolean>(
  () => !loading.value && !error.value && !!selfNode.value && placed.value.length === 0,
);

// Сводка по группам для легенды (сколько узлов каждого вида).
interface LegendItem { kind: Exclude<GraphNodeKind, 'self'>; label: string; color: string; count: number }
const legend = computed<LegendItem[]>(() => {
  const g = graph.value;
  if (!g) return [];
  return GROUP_ORDER.map((kind) => ({
    kind,
    label: NODE_META[kind].label,
    color: NODE_META[kind].border,
    count: g.nodes.filter((n) => n.kind === kind).length,
  })).filter((x) => x.count > 0);
});

const hovered = ref<number | null>(null);

function onNodeClick(node: GraphNode): void {
  emit('open', node.id);
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <!-- loading -->
    <div v-if="loading" class="grid place-items-center py-16 text-muted-foreground">
      <Loader2 class="size-6 animate-spin" />
    </div>

    <!-- error -->
    <div
      v-else-if="error"
      class="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
    >
      <AlertTriangle class="mt-0.5 size-4 shrink-0" />
      <span>{{ error }}</span>
    </div>

    <template v-else-if="selfNode">
      <!-- легенда -->
      <div v-if="legend.length" class="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
        <span class="font-medium uppercase tracking-wide text-muted-foreground">{{ tr('Структура') }}</span>
        <span
          v-for="l in legend" :key="l.kind"
          class="inline-flex items-center gap-1.5 text-muted-foreground"
        >
          <span class="size-2.5 rounded-full" :style="{ background: l.color }"></span>
          <span>{{ l.label }}</span>
          <span class="font-semibold tabular-nums text-foreground">{{ l.count }}</span>
        </span>
      </div>

      <!-- пустой граф (только self) -->
      <div
        v-if="isEmpty"
        class="grid place-items-center rounded-xl border border-dashed border-border px-6 py-12 text-center"
      >
        <span class="mb-2 grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
          <Network class="size-5" />
        </span>
        <p class="text-sm font-medium text-foreground">{{ tr('Нет связей') }}</p>
        <p class="mt-1 max-w-xs text-xs text-muted-foreground"> {{ tr('У этой записи пока нет родителя, дочерних записей, сделок или связанных записей.') }} </p>
      </div>

      <!-- граф -->
      <div v-else class="overflow-x-auto rounded-xl border bg-muted/20">
        <svg
          :viewBox="`0 0 ${viewWidth} ${viewHeight}`"
          class="mx-auto block h-auto w-full max-w-full select-none"
          :style="{ maxHeight: '540px' }"
          role="img"
          :aria-label="tr('Граф структуры записи')"
        >
          <defs>
            <clipPath :id="clipId('self')">
              <rect
                :x="selfX - SELF_W / 2 + TEXT_PAD"
                :y="selfY - SELF_H / 2 + 6"
                :width="SELF_W - TEXT_PAD * 2"
                :height="SELF_H - 12"
              />
            </clipPath>
            <template v-for="p in placed" :key="`clip-${p.node.id}`">
              <clipPath :id="clipId(p.node.id)">
                <rect
                  :x="p.x - NODE_W / 2 + TEXT_PAD"
                  :y="p.y - NODE_H / 2 + 6"
                  :width="NODE_W - TEXT_PAD * 2"
                  :height="NODE_H - 12"
                />
              </clipPath>
              <clipPath :id="clipId(`type-${p.node.id}`)">
                <rect
                  :x="p.x - NODE_W / 2 + TEXT_PAD"
                  :y="p.y - NODE_H / 2 + 6"
                  :width="p.node.statusName ? 84 : NODE_W - TEXT_PAD * 2"
                  :height="20"
                />
              </clipPath>
              <clipPath v-if="p.node.statusName" :id="clipId(`status-${p.node.id}`)">
                <rect
                  :x="p.x - NODE_W / 2 + TEXT_PAD + 90"
                  :y="p.y - NODE_H / 2 + 6"
                  :width="NODE_W - TEXT_PAD * 2 - 90"
                  :height="20"
                />
              </clipPath>
            </template>
          </defs>

          <!-- рёбра (под узлами) -->
          <g>
            <path
              v-for="p in placed" :key="`edge-${p.node.id}`"
              :d="p.edgePath"
              fill="none"
              :stroke="p.edgeColor"
              stroke-width="1.75"
              :style="{ opacity: hovered === null || hovered === p.node.id ? 0.85 : 0.25 }"
              class="transition-opacity motion-hover"
            />
            <text
              v-for="p in placed" :key="`elabel-${p.node.id}`"
              :x="p.edgeMidX"
              :y="p.edgeMidY - 6"
              text-anchor="middle"
              fill="var(--foreground)"
              font-size="12"
              class="pointer-events-none text-xs font-medium"
              :style="{ opacity: hovered === p.node.id ? 1 : 0 }"
            >{{ p.edgeLabel }}</text>
          </g>

          <!-- связанные узлы -->
          <g
            v-for="p in placed" :key="`node-${p.node.id}`"
            class="cursor-pointer"
            :style="{ opacity: hovered === null || hovered === p.node.id ? 1 : 0.55 }"
            @mouseenter="hovered = p.node.id"
            @mouseleave="hovered = null"
            role="button"
            tabindex="0"
            @keydown.enter.self.prevent="onNodeClick(p.node)"
            @keydown.space.self.prevent="onNodeClick(p.node)"
            :aria-label="tr('#{v0} · {v1} — открыть запись', { v0: p.node.id, v1: p.node.title })"
            @focus="hovered = p.node.id"
            @blur="hovered = null"
            @click="onNodeClick(p.node)"
          >
            <rect
              :x="p.x - NODE_W / 2"
              :y="p.y - NODE_H / 2"
              :width="NODE_W"
              :height="NODE_H"
              rx="10"
              :fill="p.meta.fill"
              :stroke="p.meta.border"
              stroke-width="1.5"
              class="transition-[filter] motion-hover"
              :style="{ filter: hovered === p.node.id ? 'drop-shadow(0 4px 8px rgb(0 0 0 / 0.12))' : 'none' }"
            />
            <!-- бейдж типа -->
            <g :clip-path="`url(#${clipId(`type-${p.node.id}`)})`">
              <text
                :x="p.x - NODE_W / 2 + TEXT_PAD"
                :y="p.y - NODE_H / 2 + 20"
                font-size="12"
                class="pointer-events-none text-xs font-semibold"
                :fill="p.meta.text"
              >{{ truncate(typeLabel(p.node.objectTypeKey), p.node.statusName ? 11 : 22) }}</text>
            </g>
            <!-- статус справа -->
            <g v-if="p.node.statusName" :clip-path="`url(#${clipId(`status-${p.node.id}`)})`">
              <text
                :x="p.x + NODE_W / 2 - TEXT_PAD"
                :y="p.y - NODE_H / 2 + 20"
                text-anchor="end"
                fill="var(--muted-foreground)"
                font-size="12"
                class="pointer-events-none text-xs"
              >{{ truncate(p.node.statusName, 11) }}</text>
            </g>
            <!-- заголовок -->
            <g :clip-path="`url(#${clipId(p.node.id)})`">
              <text
                :x="p.x - NODE_W / 2 + TEXT_PAD"
                :y="p.y + NODE_H / 2 - 14"
                fill="var(--foreground)"
                font-size="12"
                class="pointer-events-none text-xs font-medium"
              >{{ truncate(p.node.title, 22) }}</text>
            </g>
            <title>#{{ p.node.id }} · {{ p.node.title }}{{ p.node.statusName ? ` (${p.node.statusName})` : '' }} {{ tr('— открыть запись') }}</title>
          </g>

          <!-- self-узел в центре (поверх) -->
          <g v-if="selfNode">
            <rect
              :x="selfX - SELF_W / 2"
              :y="selfY - SELF_H / 2"
              :width="SELF_W"
              :height="SELF_H"
              rx="12"
              fill="var(--primary)"
              stroke="var(--border)"
              stroke-width="1"
            />
            <g :clip-path="`url(#${clipId('self')})`">
              <text
                :x="selfX - SELF_W / 2 + TEXT_PAD"
                :y="selfY - SELF_H / 2 + 22"
                font-size="12"
                class="pointer-events-none text-xs font-semibold"
                fill="var(--primary-foreground)"
                opacity="0.9"
              >{{ truncate(typeLabel(selfNode.objectTypeKey), 24) }}</text>
              <text
                :x="selfX - SELF_W / 2 + TEXT_PAD"
                :y="selfY + SELF_H / 2 - 15"
                font-size="13"
                class="pointer-events-none text-[13px] font-semibold"
                fill="var(--primary-foreground)"
              >{{ truncate(selfNode.title, 22) }}</text>
            </g>
            <title>#{{ selfNode.id }} · {{ selfNode.title }}</title>
          </g>
        </svg>
      </div>

      <p class="text-xs text-muted-foreground"> {{ tr('Нажмите на узел, чтобы открыть запись. Выделенный узел — текущая запись.') }} </p>
    </template>
  </div>
</template>
