<script setup lang="ts">
// Левая панель фильтров «Хроники». Самодостаточна: всё состояние и действия
// берёт из singleton-стора useChronicle(). Рендерится в ЛЕВОМ САЙДБАРЕ
// приложения (App.vue) как `<ChronicleFilters />` без props. Ширину задаёт
// родитель — внутри w-full. Делит стор с ChronicleView в рабочей области.
import { computed, ref, watch, type Component } from 'vue';
import { useChronicle } from './use-chronicle';
import { EVENT_TYPES, type EventTypeIcon } from './chronicle-filter';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Cog,
  GitBranch,
  Mail,
  MessageSquare,
  PencilLine,
  Phone,
  RotateCcw,
  Send,
  User as UserIcon, Tag,
} from '@/components/icons';
import { t } from '@/i18n';

const chronicle = useChronicle();
const { filters, users, objectTypes, eventTypeCounts, objectTypeCounts, hasActiveFilters } =
  chronicle;

// Резолв имени иконки из чистого хелпера в компонент значка ДС (хелпер без Vue).
const ICONS: Readonly<Record<EventTypeIcon, Component>> = {
  MessageSquare,
  GitBranch,
  Send,
  Mail,
  Phone,
  PencilLine,
  Tag,
  Cog,
};

// Пресеты серверного периода (последние N дней; null = всё время).
interface PeriodPreset {
  label: string;
  days: number | null;
}
const PERIOD_PRESETS = computed<readonly PeriodPreset[]>(() => [
  { label: t('24 часа'), days: 1 },
  { label: t('7 дней'), days: 7 },
  { label: t('30 дней'), days: 30 },
  { label: t('90 дней'), days: 90 },
  { label: t('Всё время'), days: null },
]);

function eventCount(key: string): number {
  return eventTypeCounts.value.get(key) ?? 0;
}

function objectCount(key: string): number {
  return objectTypeCounts.value.get(key) ?? 0;
}

// ── поиск с дебаунсом ~250 мс ──
const searchInput = ref(filters.q);
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

watch(searchInput, (v) => {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    chronicle.setQuery(typeof v === 'string' ? v : String(v ?? ''));
  }, 250);
});

// Сброс фильтров должен синхронизировать локальное поле поиска.
function onReset(): void {
  chronicle.resetFilters();
  searchInput.value = '';
}

// ── автор: строковый прокси для DS Select ('all' = любой) ──
const authorValue = computed<string>({
  get: () => (filters.authorId == null ? 'all' : String(filters.authorId)),
  set: (v: string) => {
    chronicle.setAuthor(v === 'all' ? null : Number(v));
  },
});
</script>

<template>
  <div class="flex w-full flex-col gap-3">
    <!-- только моё -->
    <Button
      type="button"
      variant="outline"
      size="sm"
      :selected="filters.onlyMine"
      :aria-pressed="filters.onlyMine"
      class="h-auto w-full justify-start gap-2.5 px-2.5 py-2 text-left text-sm font-medium motion-safe:active:translate-y-0"
      @click="chronicle.toggleOnlyMine()"
    >
      <UserIcon class="size-4 shrink-0" aria-hidden="true" />
      <span class="flex-1 truncate">{{ t('Только моё') }}</span>
    </Button>

    <!-- период (серверный) -->
    <section class="rounded-card border border-border bg-card p-1.5 shadow-card">
      <div class="px-1.5 pb-1 pt-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {{ t('Период') }}
      </div>
      <ButtonGroup orientation="vertical" :attached="false" :aria-label="t('Период')" class="flex w-full gap-0.5">
        <Button
          v-for="p in PERIOD_PRESETS"
          :key="String(p.days)"
          type="button"
          variant="ghost"
          size="sm"
          :selected="chronicle.periodDays.value === p.days"
          :aria-pressed="chronicle.periodDays.value === p.days"
          class="h-auto w-full justify-start px-2.5 py-1.5 text-left text-sm motion-safe:active:translate-y-0"
          :class="chronicle.periodDays.value === p.days ? 'font-medium' : 'font-normal'"
          @click="chronicle.setPeriod(p.days)"
        >
          {{ p.label }}
        </Button>
      </ButtonGroup>
    </section>

    <!-- поиск -->
    <Input v-model="searchInput" :aria-label="t('Поиск в событиях')" :placeholder="t('Поиск в событиях…')" />

    <!-- тип события -->
    <section class="rounded-card border border-border bg-card p-1.5 shadow-card">
      <div class="px-1.5 pb-1 pt-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {{ t('Тип события') }}
      </div>
      <ButtonGroup orientation="vertical" :attached="false" :aria-label="t('Тип события')" class="flex w-full gap-0.5">
        <Button
          v-for="g in EVENT_TYPES"
          :key="g.key"
          type="button"
          variant="ghost"
          size="sm"
          :selected="filters.eventTypes.has(g.key)"
          :aria-pressed="filters.eventTypes.has(g.key)"
          class="h-auto w-full justify-start gap-2.5 px-2.5 py-1.5 text-left text-sm motion-safe:active:translate-y-0"
          :class="filters.eventTypes.has(g.key) ? 'font-medium' : 'font-normal'"
          @click="chronicle.toggleEventType(g.key)"
        >
          <component :is="ICONS[g.icon]" class="size-4 shrink-0" aria-hidden="true" />
          <span class="min-w-0 flex-1 truncate">{{ t(g.label) }}</span>
          <span
            class="grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-xs font-semibold tabular-nums"
            :class="
              filters.eventTypes.has(g.key)
                ? 'bg-primary text-primary-foreground'
                : 'bg-muted text-muted-foreground'
            "
          >
            {{ eventCount(g.key) }}
          </span>
        </Button>
      </ButtonGroup>
    </section>

    <!-- тип объекта -->
    <section
      v-if="objectTypes.length"
      class="rounded-card border border-border bg-card p-1.5 shadow-card"
    >
      <div class="px-1.5 pb-1 pt-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {{ t('Тип объекта') }}
      </div>
      <ButtonGroup
        orientation="vertical"
        :attached="false"
        :aria-label="t('Тип объекта')"
        class="flex max-h-56 w-full gap-0.5 overflow-y-auto"
      >
        <Button
          v-for="t in objectTypes"
          :key="t.key"
          type="button"
          variant="ghost"
          size="sm"
          :selected="filters.objectTypes.has(t.key)"
          :aria-pressed="filters.objectTypes.has(t.key)"
          class="h-auto w-full justify-start gap-2.5 px-2.5 py-1.5 text-left text-sm focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
          :class="filters.objectTypes.has(t.key) ? 'font-medium' : 'font-normal'"
          @click="chronicle.toggleObjectType(t.key)"
        >
          <span class="min-w-0 flex-1 truncate">{{ t.name }}</span>
          <span
            class="grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-xs font-semibold tabular-nums"
            :class="
              filters.objectTypes.has(t.key)
                ? 'bg-primary text-primary-foreground'
                : 'bg-muted text-muted-foreground'
            "
          >
            {{ objectCount(t.key) }}
          </span>
        </Button>
      </ButtonGroup>
    </section>

    <!-- автор -->
    <section class="rounded-card border border-border bg-card p-1.5 shadow-card">
      <div class="px-1.5 pb-1 pt-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {{ t('Автор') }}
      </div>
      <!-- При «Только моё» выбор автора заблокирован: два фильтра по автору
           противоречили друг другу, и лента оставалась пустой без объяснения. -->
      <Select
        :model-value="authorValue"
        :disabled="filters.onlyMine"
        @update:model-value="authorValue = String($event ?? 'all')"
      >
        <SelectTrigger class="h-9 w-full" :aria-label="t('Автор события')">
          <SelectValue :placeholder="t('Все авторы')" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{{ t('Все авторы') }}</SelectItem>
          <SelectItem v-for="u in users" :key="u.id" :value="String(u.id)">{{ u.name }}</SelectItem>
        </SelectContent>
      </Select>
      <p v-if="filters.onlyMine" class="px-1.5 pb-1 pt-1 text-xs text-muted-foreground">
        {{ t('Включено «Только моё» — лента показывает ваши события.') }}
      </p>
    </section>

    <!-- сброс -->
    <Button
      v-if="hasActiveFilters"
      type="button"
      variant="outline"
      size="sm"
      class="h-auto w-full gap-2 py-2 text-sm text-muted-foreground hover:text-foreground"
      @click="onReset"
    >
      <RotateCcw class="size-4" aria-hidden="true" />
      <span>{{ t('Сбросить фильтры') }}</span>
    </Button>
  </div>
</template>
