<script setup lang="ts">
// Средняя панель: тулбар (выбрать все + поиск с debounce + сортировка + обновить),
// быстрые фильтры-чипы, бар массовых действий (при наличии выбора) и список ТРЕДОВ.
// Строка треда: чекбокс (при наведении/выборе), аватар, отправитель последнего,
// тема, превью, дата, БЕЙДЖ счётчика писем (если >1), индикатор непрочитанных,
// звезда, вложения, метки-чипы. Одиночный клик → открыть ветку; двойной → окно.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import type { MailBatchAction, MailFolderKey, MailLabel, MailNextStep, MailThread } from '../api';
import { nextStepLabel, nextStepOverdue } from './next-step';
import type { MailFilters, MailSortBy } from './use-mail';
import {
  addrLabel, cleanMailPreview, formatMailDate, formatMailDateFull, initials, pluralLetters,
} from './mail-types';
import { labelMap, resolveLabels, labelSoftStyle } from './mail-labels';
import { useMailSettings } from './use-mail-settings';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
  Search, RefreshCw, Paperclip, Star, User, Inbox,
  ArrowDownUp, Check, MailWarning, X, Tag, Loader2,
} from '@/components/icons';
import MailBulkBar from './MailBulkBar.vue';
import MailContextMenu from './MailContextMenu.vue';
import { t as tr, tp } from '@/i18n';

/** Ближайший открытый «следующий шаг» среди писем ветки. */
function waitingStep(t: MailThread): MailNextStep | null {
  const steps = props.nextSteps;
  if (!steps?.size) return null;
  const found = t.messageIds.flatMap((id) => { const s = steps.get(id); return s ? [s] : []; });
  return found.sort((l, r) => (l.dueAt ?? '9').localeCompare(r.dueAt ?? '9'))[0] ?? null;
}

const props = defineProps<{
  threads: MailThread[];
  /** Открытые «следующие шаги» по письмам: отметка «ждёт» в строке (GitLab #177). */
  nextSteps?: ReadonlyMap<number, MailNextStep>;
  activeThreadId: string | null;
  loading: boolean;
  checking: boolean;
  error?: string;
  sortBy: MailSortBy;
  filters: MailFilters;
  activeFilterCount: number;
  labels: MailLabel[];
  activeLabelName: string | null;
  savedFilterName: string | null;   // активный сохранённый фильтр (для пустого состояния)
  searchQuery: string;              // слово поиска из стора (его ставит и фильтр)
  // выбор
  isSelected: (threadId: string) => boolean;
  selectionCount: number;
  hasSelection: boolean;
  allSelected: boolean;
  bulkBusy: boolean;
  currentFolder: MailFolderKey;
  showMailbox: boolean;   // показывать подпись «пришло на ящик …» (режим «Все ящики»)
  hiddenCount: number;    // сколько писем папки скрыл выбор ящика (0 — ничего не скрыто)
  scopeLabel: string;     // название выбранного ящика (для объяснения)
  hasMore?: boolean;      // за загруженными строками есть ещё (кнопка «Показать ещё»)
  loadingMore?: boolean;
}>();

/** «относится» для одного письма, «относятся» для остальных / «belongs» / «belong». */
function relatesVerb(n: number): string {
  return tp(n, ['относится', 'относятся', 'относятся'], ['belongs', 'belong']);
}

const emit = defineEmits<{
  (e: 'open', threadId: string): void;
  (e: 'load-more'): void;
  (e: 'open-full', threadId: string): void;
  (e: 'star', payload: { threadId: string; starred: boolean }): void;
  (e: 'search', q: string): void;
  (e: 'refresh'): void;
  (e: 'sort', sort: MailSortBy): void;
  (e: 'toggle-filter', key: keyof MailFilters): void;
  (e: 'reset-filters'): void;
  (e: 'clear-saved-filter'): void;
  // выбор
  (e: 'toggle-select', threadId: string): void;
  (e: 'toggle-select-all'): void;
  (e: 'clear-selection'): void;
  (e: 'bulk-action', action: MailBatchAction, folder?: MailFolderKey): void;
  (e: 'bulk-label', payload: { labelId: number; on: boolean }): void;
  (e: 'bulk-shelve', category: string | null): void;
  // меню правой кнопки: действие по одной ветке, выделение не трогаем
  (e: 'row-action', payload: { thread: MailThread; action: MailBatchAction; folder?: MailFolderKey }): void;
  (e: 'row-shelve', payload: { thread: MailThread; category: string | null }): void;
  (e: 'row-rule', payload: { email: string; category: string }): void;
  (e: 'row-label-rule', payload: { email: string; labelId: number }): void;
  (e: 'row-label-one', payload: { thread: MailThread; labelId: number }): void;
  (e: 'show-all-accounts'): void;
}>();

const SEARCH_DEBOUNCE_MS = 300;

// Поле поиска повторяет то, что в сторе: слово туда кладёт не только человек,
// но и применённый фильтр, а смена папки его стирает. Без этой связи поле врало
// бы — показывало пустоту при работающем поиске и наоборот.
const query = ref(props.searchQuery);
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
watch(() => props.searchQuery, (v) => {
  if (v !== query.value.trim()) {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = null;
    query.value = v;
  }
});

watch(() => props.currentFolder, () => {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = null;
  query.value = props.searchQuery;
});

watch(query, (value) => {
  if (debounceTimer) clearTimeout(debounceTimer);
  // Изменение пришло от родителя (смена папки/фильтра): не отправляем его
  // обратно с задержкой, которая может перезаписать новое состояние.
  if (value.trim() === props.searchQuery.trim()) {
    debounceTimer = null;
    return;
  }
  debounceTimer = setTimeout(() => emit('search', value.trim()), SEARCH_DEBOUNCE_MS);
});

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer);
});

const SORT_OPTIONS: ReadonlyArray<{ value: MailSortBy; label: string }> = [
  { value: 'date_desc', label: tr('Сначала новые') },
  { value: 'date_asc', label: tr('Сначала старые') },
  { value: 'sender', label: tr('По отправителю') },
  { value: 'subject', label: tr('По теме') },
  { value: 'unread_first', label: tr('Сначала непрочитанные') },
];

const FILTER_CHIPS: ReadonlyArray<{ key: keyof MailFilters; label: string }> = [
  { key: 'realOnly', label: tr('Только переписка') },
  { key: 'unreadOnly', label: tr('Непрочитанные') },
  { key: 'withAttachments', label: tr('Со вложением') },
  { key: 'starredOnly', label: tr('Избранные') },
];

const sortLabel = computed<string>(
  () => SORT_OPTIONS.find((o) => o.value === props.sortBy)?.label ?? tr('Сортировка'),
);

const map = computed(() => labelMap(props.labels));

/*
 * Метки, уже назначенные выбранным письмам.
 *
 * Массовое меню получало пустой список назначенных, поэтому у меток никогда не
 * стояла галочка, а повторный клик снова назначал метку вместо того, чтобы её
 * снять. Считаем по выбранным веткам: метка отмечена, если стоит у всех.
 */
const selectedLabelIds = computed<number[]>(() => {
  const chosen = props.threads.filter((t) => props.isSelected(t.threadId));
  if (!chosen.length) return [];
  const counts = new Map<number, number>();
  for (const t of chosen) {
    for (const id of new Set(t.labelIds ?? [])) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts.entries()].filter(([, n]) => n === chosen.length).map(([id]) => id);
});
function threadLabels(t: MailThread): MailLabel[] {
  return resolveLabels(t.labelIds, map.value);
}

// ── применение настроек вида: плотность списка и число строк превью ──
const settingsStore = useMailSettings();
const isCompact = computed<boolean>(() => settingsStore.settings.value.density === 'compact');
// Класс line-clamp-N по числу строк превью (1–3); строки динамически не строим, чтобы
// Tailwind-классы попали в сборку.
const previewClampClass = computed<string>(() => {
  const lines = settingsStore.settings.value.previewLines;
  if (lines >= 3) return 'line-clamp-3';
  if (lines === 2) return 'line-clamp-2';
  return 'line-clamp-1';
});

function toggleStar(t: MailThread): void {
  emit('star', { threadId: t.threadId, starred: !t.starred });
}
</script>

<template>
  <section class="flex min-w-0 flex-1 flex-col rounded-card border border-border bg-card shadow-card">
    <!-- тулбар: выбрать все + поиск + сортировка + обновить -->
    <div class="flex items-center gap-2 border-b border-border p-2.5">
      <div class="grid size-9 shrink-0 place-items-center" :title="tr('Выбрать все')">
        <Checkbox
          :model-value="allSelected"
          :aria-label="tr('Выбрать все переписки')"
          @update:model-value="emit('toggle-select-all')"
        />
      </div>

      <div class="relative min-w-0 flex-1">
        <Search class="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input v-model="query" :placeholder="tr('Поиск в письмах…')" class="h-9 pl-8" />
      </div>

      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <Button
            type="button"
            variant="outline"
            size="icon"
            class="shrink-0 text-muted-foreground hover:text-foreground"
            :title="tr('Сортировка: {v0}', { v0: sortLabel })"
            :aria-label="tr('Сортировка: {v0}', { v0: sortLabel })"
          >
            <ArrowDownUp class="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" class="w-56">
          <DropdownMenuLabel>{{ tr('Сортировка') }}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            v-for="opt in SORT_OPTIONS"
            :key="opt.value"
            @select="emit('sort', opt.value)"
          >
            <Check class="size-4" :class="opt.value === sortBy ? 'opacity-100' : 'opacity-0'" />
            <span>{{ opt.label }}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <!-- Загрузка списка кнопку не запирает: пока письма грузятся, она — способ
           запросить почту заново, а не серый квадрат (жучок №111). Запирает её
           только уже идущая проверка, чтобы не плодить параллельные. -->
      <Button
        type="button"
        variant="outline"
        size="icon"
        class="shrink-0 text-muted-foreground hover:text-foreground"
        :disabled="checking"
        :title="checking ? tr('Проверяем почту…') : tr('Проверить почту')"
        :aria-label="checking ? tr('Проверяем почту…') : tr('Проверить почту')"
        @click="emit('refresh')"
      >
        <RefreshCw class="size-4" :class="{ 'animate-spin': loading || checking }" />
      </Button>
    </div>

    <!-- активный фильтр-метка -->
    <div
      v-if="activeLabelName"
      class="flex items-center gap-1.5 border-b border-border bg-primary/[0.04] px-2.5 py-1.5 text-xs"
    >
      <Tag class="size-3.5 text-primary" />
      <span class="text-muted-foreground">{{ tr('Метка:') }}</span>
      <span class="font-medium text-primary">{{ activeLabelName }}</span>
    </div>

    <!-- бар массовых действий -->
    <MailBulkBar
      v-if="hasSelection"
      :count="selectionCount"
      :busy="bulkBusy"
      :labels="labels"
      :assigned-ids="selectedLabelIds"
      :current-folder="currentFolder"
      @action="(a, f) => emit('bulk-action', a, f)"
      @label="(p) => emit('bulk-label', p)"
      @shelve="(c) => emit('bulk-shelve', c)"
      @clear="emit('clear-selection')"
    />

    <!-- быстрые фильтры-чипы -->
    <div v-else class="flex flex-wrap items-center gap-1 border-b border-border/80 bg-muted/25 px-2 py-1.5">
      <Button
        v-for="chip in FILTER_CHIPS"
        :key="chip.key"
        type="button"
        variant="outline"
        size="xs"
        :selected="filters[chip.key]"
        :aria-pressed="filters[chip.key]"
        class="h-auto min-h-6 gap-1 px-2 py-0.5 [&_svg:not(.v5b-glass-icon)]:size-3"
        :class="filters[chip.key] ? '' : 'text-muted-foreground hover:text-foreground'"
        @click="emit('toggle-filter', chip.key)"
      >
        <Check v-if="filters[chip.key]" class="size-3" />
        {{ chip.label }}
      </Button>

      <Button
        v-if="activeFilterCount > 0"
        type="button"
        variant="ghost"
        size="xs"
        class="ml-auto h-auto min-h-6 gap-1 rounded-full px-2 py-0.5 font-normal text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3"
        :title="tr('Сбросить фильтры')"
        @click="emit('reset-filters')"
      >
        <X class="size-3" /> {{ tr('Сбросить') }} </Button>
    </div>

    <!-- скелет -->
    <div v-if="loading && threads.length === 0" class="flex-1 space-y-px overflow-hidden p-1.5">
      <div v-for="i in 8" :key="i" class="flex gap-3 px-2.5 py-3">
        <div class="size-9 shrink-0 animate-pulse rounded-full bg-skeleton"></div>
        <div class="min-w-0 flex-1 space-y-2">
          <div class="h-3 w-2/3 animate-pulse rounded bg-skeleton"></div>
          <div class="h-3 w-full animate-pulse rounded bg-skeleton"></div>
        </div>
      </div>
    </div>

    <div v-else-if="error && threads.length === 0" class="grid flex-1 place-items-center px-6 py-16 text-center">
      <div>
        <MailWarning class="mx-auto mb-3 size-8 text-muted-foreground" />
        <p class="text-sm font-medium text-foreground">{{ tr('Не удалось загрузить письма') }}</p>
        <p class="mt-1 text-xs text-muted-foreground">{{ tr('Нажмите «Повторить загрузку» выше.') }}</p>
      </div>
    </div>

    <!-- пусто из-за фильтров -->
    <div
      v-else-if="threads.length === 0 && (activeFilterCount > 0 || activeLabelName || savedFilterName || query.trim())"
      class="grid flex-1 place-items-center px-6 py-16 text-center"
    >
      <div>
        <span class="mx-auto mb-3 grid size-12 place-items-center rounded-2xl bg-muted/60 text-muted-foreground">
          <MailWarning class="size-6" />
        </span>
        <p class="text-sm font-medium text-foreground">{{ tr('Ничего не найдено') }}</p>
        <p class="mt-1 text-xs text-muted-foreground">
          {{ savedFilterName ? tr('Под условия фильтра «{v0}» переписок нет', { v0: savedFilterName }) : tr('Под выбранные условия переписок нет') }}
        </p>
        <Button
          v-if="savedFilterName"
          type="button"
          variant="secondary"
          size="xs"
          class="mt-3 gap-1 [&_svg:not(.v5b-glass-icon)]:size-3.5"
          @click="emit('clear-saved-filter')"
        >
          <X class="size-3.5" /> {{ tr('Показать всю папку') }} </Button>
        <Button
          v-else-if="activeFilterCount > 0 || activeLabelName"
          type="button"
          variant="secondary"
          size="xs"
          class="mt-3 gap-1 [&_svg:not(.v5b-glass-icon)]:size-3.5"
          @click="emit('reset-filters')"
        >
          <X class="size-3.5" /> {{ tr('Сбросить фильтры') }} </Button>
      </div>
    </div>

    <!-- пусто -->
    <div v-else-if="threads.length === 0" class="grid flex-1 place-items-center px-6 py-16 text-center">
      <div>
        <span class="mx-auto mb-3 grid size-12 place-items-center rounded-2xl bg-muted/60 text-muted-foreground">
          <Inbox class="size-6" />
        </span>
        <p class="text-sm font-medium text-foreground">
          {{ hiddenCount > 0 ? tr('В ящике {v0} писем нет', { v0: scopeLabel }) : tr('Писем нет') }}
        </p>
        <p class="mt-1 text-xs text-muted-foreground">
          <template v-if="hiddenCount > 0">
            {{ hiddenCount }} {{ pluralLetters(hiddenCount) }} {{ tr('этой папки') }} {{ relatesVerb(hiddenCount) }} {{ tr('к другим ящикам или не привязаны ни к одному') }} </template>
          <template v-else>{{ tr('Здесь появятся переписки этой папки') }}</template>
        </p>
        <Button
          v-if="hiddenCount > 0"
          type="button"
          variant="outline"
          size="xs"
          class="mt-3 gap-1.5 [&_svg:not(.v5b-glass-icon)]:size-3.5"
          @click="emit('show-all-accounts')"
        >
          <Inbox class="size-3.5" /> {{ tr('Показать все ящики') }} </Button>
      </div>
    </div>

    <!-- список тредов -->
    <ul v-else class="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
      <MailContextMenu
        v-for="t in threads"
        :key="t.threadId"
        :thread="t"
        :labels="labels"
        @open="emit('open', t.threadId)"
        @open-full="emit('open-full', t.threadId)"
        @act="(a, f) => emit('row-action', { thread: t, action: a, folder: f })"
        @shelve="(c) => emit('row-shelve', { thread: t, category: c })"
        @rule="(p) => emit('row-rule', p)"
        @label-rule="(p) => emit('row-label-rule', p)"
        @label-one="(labelId) => emit('row-label-one', { thread: t, labelId })"
      >
      <li
        class="group flex cursor-pointer select-none gap-2 border-l-2 px-2.5 transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
        :class="[
          isCompact ? 'py-1.5' : 'py-2.5',
          // Открытое письмо — единое выделение (синяя полоса слева + подсветка);
          // выбранные чекбоксом для массовых действий — лёгкая синяя заливка.
          t.threadId === activeThreadId ? 'border-l-primary bg-primary/10'
            : isSelected(t.threadId) ? 'border-l-transparent bg-primary/[0.06]'
            : 'border-l-transparent hover:bg-row-hover',
          t.unread > 0 && t.threadId !== activeThreadId ? 'bg-primary/[0.03]' : '',
        ]"
        role="button"
        tabindex="0"
        :data-thread-id="t.threadId"
        @click="emit('open', t.threadId)"
        @dblclick="emit('open-full', t.threadId)"
        @keydown.enter.prevent="emit('open', t.threadId)"
        @keydown.space.prevent="emit('open', t.threadId)"
      >
        <!-- индикатор непрочитанного + аватар (чекбокс поверх при наведении/выборе) -->
        <div class="flex items-start gap-1.5 pt-0.5">
          <span
            class="size-2 shrink-0 rounded-full"
            :class="[t.unread > 0 ? 'bg-primary' : 'bg-transparent', isCompact ? 'mt-2.5' : 'mt-3.5']"
          ></span>
          <div class="relative shrink-0" :class="isCompact ? 'size-7' : 'size-9'">
            <Avatar
              class="size-full transition-opacity"
              :class="isSelected(t.threadId) || hasSelection ? 'opacity-0' : 'group-hover:opacity-0'"
            >
              <AvatarFallback class="text-xs">{{ initials(addrLabel(t.last) || t.last.email) }}</AvatarFallback>
            </Avatar>
            <div
              class="absolute inset-0 grid place-items-center rounded-full transition-opacity focus-within:bg-card/95 focus-within:opacity-100"
              :class="isSelected(t.threadId) || hasSelection ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'"
              @click.stop
            >
              <Checkbox
                :model-value="isSelected(t.threadId)"
                :aria-label="tr('Выбрать переписку: {v0}', { v0: t.subject || tr('без темы') })"
                @update:model-value="emit('toggle-select', t.threadId)"
              />
            </div>
          </div>
        </div>

        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5">
            <span
              class="min-w-0 flex-1 truncate text-sm"
              :class="t.unread > 0 ? 'font-semibold text-foreground' : 'text-foreground'"
              :title="addrLabel(t.last) || t.last.email || tr('Без отправителя')"
            >
              {{ addrLabel(t.last) || t.last.email || tr('Без отправителя') }}
            </span>
            <span
              v-if="t.count > 1"
              class="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-muted px-1.5 text-xs font-semibold tabular-nums text-muted-foreground"
              :title="tr('{v0} {v1} в переписке', { v0: t.count, v1: pluralLetters(t.count) })"
            >{{ t.count }}</span>
            <Paperclip v-if="t.hasAttachments" class="size-3.5 shrink-0 text-muted-foreground" />
            <time
              class="shrink-0 text-xs tabular-nums text-muted-foreground"
              :title="formatMailDateFull(t.date)"
            >{{ formatMailDate(t.date) }}</time>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="min-h-6 min-w-6 size-6 shrink-0 focus-visible:focus-ring-inset"
              :title="t.starred ? tr('Открепить') : tr('Закрепить сверху')"
              :aria-label="t.starred ? tr('Открепить') : tr('Закрепить сверху')"
              @click.stop="toggleStar(t)"
            >
              <Star
                class="size-4"
                :class="t.starred ? 'fill-current text-status-warning-icon' : 'text-muted-foreground/50'"
              />
            </Button>
          </div>

          <p
            class="mt-0.5 truncate text-sm"
            :class="t.unread > 0 ? 'font-medium text-foreground' : 'text-foreground/90'"
          >
            {{ t.subject || tr('(без темы)') }}
          </p>
          <p
            v-if="!isCompact"
            class="mt-0.5 text-xs text-muted-foreground"
            :class="previewClampClass"
          >{{ cleanMailPreview(t.preview) || '—' }}</p>

          <!-- на какой из подключённых ящиков пришло письмо (только в сводном режиме) -->
          <p
            v-if="showMailbox && t.mailboxEmail"
            class="mt-1 flex items-center gap-1 text-xs text-muted-foreground/80"
            :title="tr('Письмо получено на ящик {v0}', { v0: t.mailboxEmail })"
          >
            <Inbox class="size-3 shrink-0" />
            <span class="min-w-0 truncate">{{ t.mailboxEmail }}</span>
          </p>

          <!-- метки-чипы + статус клиента/шага + CRM-контакт -->
          <div
            v-if="(!isCompact && (t.isClient || waitingStep(t) || threadLabels(t).length || t.contactName)) || (isCompact && waitingStep(t))"
            class="mt-1.5 flex flex-wrap items-center gap-1"
          >
            <span
              v-if="!isCompact && t.isClient"
              class="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-xs font-semibold text-primary"
              :title="tr('Контакт из справочника: группа «Клиент» или группа не задана')"
            >{{ tr('Клиент') }}</span>
            <span
              v-if="waitingStep(t)"
              class="max-w-40 shrink-0 truncate rounded-full px-1.5 py-0.5 text-xs font-medium"
              :class="nextStepOverdue(waitingStep(t)!) ? 'bg-status-danger-bg text-status-danger-fg' : 'bg-status-warning-bg text-status-warning-fg'"
              :title="nextStepLabel(waitingStep(t)!)"
              data-test="thread-next-step"
            >{{ tr('ждёт') }}</span>
            <template v-if="!isCompact">
              <span
                v-for="l in threadLabels(t)"
                :key="l.id"
                class="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-xs font-medium"
                :style="labelSoftStyle(l)"
              >
                <Tag class="size-2.5" /> {{ l.name }}
              </span>
              <span
                v-if="t.contactName"
                class="inline-flex items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary"
              >
                <User class="size-3" /> {{ t.contactName }}
              </span>
            </template>
          </div>
        </div>
      </li>
      </MailContextMenu>

      <!-- Сервер отдаёт по сотне строк; старше — по кнопке, а не никогда (M11). -->
      <li v-if="hasMore" class="flex justify-center px-2.5 py-3">
        <Button
          type="button"
          variant="outline"
          size="xs"
          class="gap-1.5 text-muted-foreground hover:text-foreground focus-visible:focus-ring-inset [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :disabled="loadingMore"
          @click="emit('load-more')"
        >
          <Loader2 v-if="loadingMore" class="size-3.5 animate-spin" /> {{ tr('Показать ещё') }} </Button>
      </li>

      <!-- хвост: сколько писем этой папки скрыл выбор ящика -->
      <li v-if="hiddenCount > 0" class="px-3 py-2.5 text-center">
        <Button
          type="button"
          variant="link"
          size="xs"
          class="h-auto min-w-0 whitespace-normal px-1 py-0.5 text-center font-normal text-muted-foreground hover:text-foreground focus-visible:focus-ring-inset"
          @click="emit('show-all-accounts')"
        > {{ tr('Ещё') }} {{ hiddenCount }} {{ pluralLetters(hiddenCount) }} {{ tr('этой папки не') }} {{ relatesVerb(hiddenCount) }} {{ tr('к ящику') }} {{ scopeLabel }} {{ tr('— показать все') }} </Button>
      </li>
    </ul>
  </section>
</template>
