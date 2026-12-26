// Singleton-стор модуля «Обзор» (дашборд).
//
// Управление дашбордом (период, срез, видимость и порядок секций, навигация по
// якорям) живёт здесь, а не внутри OverviewDashboard. Это нужно, чтобы одно и то
// же состояние делили две точки рендера:
//   - OverviewNav       — рендерится в ЛЕВОМ САЙДБАРЕ приложения (App.vue);
//   - OverviewDashboard — рендерится в рабочей области.
//
// Состояние объявлено на уровне модуля (module-scoped ref), поэтому
// useOverview() всегда возвращает один и тот же реактивный стор для всех вызовов.
// Дашборд работает и без смонтированной OverviewNav — используются дефолты стора.
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import type { Component } from 'vue';
import type { OverviewPeriod, OverviewScope } from '../api';
import { i18n } from '@/i18n';
import {
  LayoutDashboard,
  Sun,
  CalendarDays,
  LineChart,
  PieChart,
  BarChart3,
  Filter,
  Trophy,
  CalendarClock,
  Activity,
} from '@/components/icons';

/** Описание секции дашборда (для навигатора и переключателя видимости). */
export interface OverviewSection {
  /** Стабильный ключ секции (совпадает с `id="ov-${key}"` якоря в дашборде). */
  readonly key: string;
  /** Человекочитаемое название для левой панели. */
  readonly label: string;
  /** Значок ДС для строки секции. */
  readonly icon: Component;
}

/**
 * Упорядоченный список секций дашборда. Порядок и ключи строго соответствуют
 * тому, что рендерит OverviewDashboard (см. якоря `id="ov-${key}"`).
 */
export const SECTIONS: readonly OverviewSection[] = [
  { key: 'kpi', label: i18n('Показатели'), icon: LayoutDashboard },
  { key: 'myday', label: i18n('Мой день'), icon: Sun },
  { key: 'calendar', label: i18n('Календарь'), icon: CalendarDays },
  { key: 'sales', label: i18n('Продажи по времени'), icon: LineChart },
  { key: 'sources', label: i18n('Источники'), icon: PieChart },
  { key: 'workload', label: i18n('Поставлено за период'), icon: BarChart3 },
  { key: 'funnel', label: i18n('Воронка'), icon: Filter },
  { key: 'tops', label: i18n('Топы'), icon: Trophy },
  { key: 'deadlines', label: i18n('Дедлайны'), icon: CalendarClock },
  { key: 'activity', label: i18n('Активность'), icon: Activity },
] as const;

/** Опция периода для сегмент-контролов (шапка + левая панель). */
export interface PeriodOption {
  readonly value: OverviewPeriod;
  readonly label: string;
}
/** Опция среза для сегмент-контролов (шапка + левая панель). */
export interface ScopeOption {
  readonly value: OverviewScope;
  readonly label: string;
}

export const PERIOD_OPTIONS: readonly PeriodOption[] = [
  { value: 'today', label: i18n('Сегодня') },
  { value: 'week', label: i18n('Неделя') },
  { value: 'month', label: i18n('Месяц') },
  { value: 'quarter', label: i18n('Квартал') },
] as const;

export const SCOPE_OPTIONS: readonly ScopeOption[] = [
  { value: 'mine', label: i18n('Мои') },
  { value: 'team', label: i18n('Команда') },
  { value: 'all', label: i18n('Все') },
] as const;

/** Публичный интерфейс стора (refs + методы). Без any в сигнатурах. */
export interface OverviewStore {
  // состояние (read-only refs наружу)
  readonly period: Ref<OverviewPeriod>;
  readonly scope: Ref<OverviewScope>;
  readonly visible: Ref<ReadonlySet<string>>;
  /** Компактный режим левого меню «Виджеты» (только иконки, сохраняется в localStorage). */
  readonly navCompact: Ref<boolean>;
  // справочники (для рендера левой панели и шапки)
  readonly sections: readonly OverviewSection[];
  readonly periodOptions: readonly PeriodOption[];
  readonly scopeOptions: readonly ScopeOption[];
  // производные
  readonly visibleCount: ComputedRef<number>;
  // управление периодом/срезом
  setPeriod: (p: OverviewPeriod) => void;
  setScope: (s: OverviewScope) => void;
  // управление видимостью секций
  toggleSection: (key: string) => void;
  isVisible: (key: string) => boolean;
  // управление компактным режимом бокового меню
  setNavCompact: (compact: boolean) => void;
  toggleNavCompact: () => void;
  // навигация по якорям секций
  scrollToSection: (key: string) => void;
}

// Ключ localStorage для персиста СКРЫТЫХ секций.
// ВАЖНО: храним именно скрытые ключи (а не видимые). Тогда дефолт — «все секции
// видимы», а новые секции, добавленные позже (например, 'calendar'), автоматически
// считаются видимыми у существующих пользователей: их ключа нет в наборе скрытых.
// Новый ключ хранилища (v2) намеренно отличается от старого 'overview.sections'
// (который хранил видимые ключи) — это чистая миграция без неоднозначной трактовки.
const HIDDEN_STORAGE_KEY = 'overview.hiddenSections';
const NAV_COMPACT_STORAGE_KEY = 'overview.navCompact';

function loadNavCompact(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(NAV_COMPACT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function persistNavCompact(compact: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(NAV_COMPACT_STORAGE_KEY, compact ? '1' : '0');
    }
  } catch {
    // Persist не критичен — молча игнорируем (например, режим приватности).
  }
}

/** Все ключи секций (дефолтный набор «всё видимо»). */
function allSectionKeys(): Set<string> {
  return new Set(SECTIONS.map((s) => s.key));
}

/**
 * Безопасная загрузка СКРЫТЫХ секций из localStorage. Любая ошибка (нет ключа,
 * битый JSON, не-массив) → пустой набор скрытых = «все видимы». Фильтруем по
 * актуальному набору SECTIONS, чтобы устаревшие ключи не оседали в наборе.
 */
function loadHidden(): Set<string> {
  try {
    const raw = localStorage.getItem(HIDDEN_STORAGE_KEY);
    if (raw === null) return new Set<string>();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set<string>();
    const known = allSectionKeys();
    const hidden = new Set<string>();
    for (const item of parsed) {
      if (typeof item === 'string' && known.has(item)) hidden.add(item);
    }
    return hidden;
  } catch {
    return new Set<string>();
  }
}

/**
 * Видимые секции = все известные минус скрытые. Дефолт (нет persist) — все видимы,
 * поэтому новые секции автоматически видны для существующих пользователей.
 */
function loadVisible(): Set<string> {
  const hidden = loadHidden();
  const visible = new Set<string>();
  for (const key of allSectionKeys()) {
    if (!hidden.has(key)) visible.add(key);
  }
  return visible;
}

/** Безопасный персист: сохраняем СКРЫТЫЕ ключи (дополнение к видимым). */
function persistVisible(set: ReadonlySet<string>): void {
  try {
    const hidden: string[] = [];
    for (const key of allSectionKeys()) {
      if (!set.has(key)) hidden.push(key);
    }
    localStorage.setItem(HIDDEN_STORAGE_KEY, JSON.stringify(hidden));
  } catch {
    // Persist не критичен — молча игнорируем (например, режим приватности).
  }
}

// ---- module-scoped reactive state (общее для всех вызовов useOverview) ----
const period = ref<OverviewPeriod>('week');
// Этот срез управляет продажами. Персональные задачи используют общий
// task-view-scope и всегда начинают с текущего исполнителя.
const scope = ref<OverviewScope>('all');
const visible = ref<ReadonlySet<string>>(loadVisible());
const navCompact = ref<boolean>(loadNavCompact());

// ---- производные ----
const visibleCount = computed<number>(() => visible.value.size);

// ---- период / срез ----
function setPeriod(p: OverviewPeriod): void {
  period.value = p;
}

function setScope(s: OverviewScope): void {
  scope.value = s;
}

// ---- видимость секций (иммутабельная замена Set для реактивности) ----
function toggleSection(key: string): void {
  const next = new Set(visible.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  visible.value = next;
  persistVisible(next);
}

function isVisible(key: string): boolean {
  return visible.value.has(key);
}

// ---- компактный режим меню «Виджеты» ----
function setNavCompact(compact: boolean): void {
  navCompact.value = compact;
  persistNavCompact(compact);
}

function toggleNavCompact(): void {
  setNavCompact(!navCompact.value);
}

// ---- навигация по якорям секций (защищённо) ----
function scrollToSection(key: string): void {
  const el = document.getElementById(`ov-${key}`);
  el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Единый объект стора — стабильная ссылка между вызовами useOverview().
const store: OverviewStore = {
  period,
  scope,
  visible,
  navCompact,
  sections: SECTIONS,
  periodOptions: PERIOD_OPTIONS,
  scopeOptions: SCOPE_OPTIONS,
  visibleCount,
  setPeriod,
  setScope,
  toggleSection,
  isVisible,
  setNavCompact,
  toggleNavCompact,
  scrollToSection,
};

/** Доступ к singleton-стору обзора. Всегда возвращает один и тот же стор. */
export function useOverview(): OverviewStore {
  return store;
}
