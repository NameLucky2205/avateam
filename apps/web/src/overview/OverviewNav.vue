<script setup lang="ts">
// Левая панель навигации и видимости виджетов дашборда «Обзор». Самодостаточна:
// всё состояние и действия берёт из singleton-стора useOverview(). Рендерится
// в ЛЕВОМ САЙДБАРЕ приложения (App.vue) как `<OverviewNav />` без props.
// Переключатели периода и среза продаж живут в верхней шапке OverviewDashboard,
// без дублирования в левой панели.
//
// Поддерживает компактный режим (только иконки, сохраняется в localStorage),
// чтобы «Обзор» мог раскрываться практически во всю ширину экрана без бокового хрома.
import { computed } from 'vue';
import { useOverview } from './use-overview';
import { Button } from '@/components/ui/button';
import {
  Eye, EyeOff, GlassIcon, PanelLeftClose, PanelLeftOpen, type GlassIconName,
} from '@/components/icons';
import { t } from '@/i18n';

const props = withDefaults(defineProps<{
  /** Переопределяет компактный режим (например, false в мобильной выдвижной панели). */
  compact?: boolean | null;
}>(), {
  compact: null,
});

const ov = useOverview();
const { sections, visibleCount, navCompact } = ov;
const isCompact = computed(() => (props.compact !== null ? props.compact : navCompact.value));
const canToggleCompact = computed(() => props.compact === null);

const SECTION_GLASS: Readonly<Record<string, GlassIconName>> = {
  kpi: 'overview',
  myday: 'star',
  calendar: 'calendar',
  sales: 'sales',
  sources: 'users',
  workload: 'tasks',
  funnel: 'sales',
  tops: 'star',
  deadlines: 'calendar',
  activity: 'ai',
};
function sectionGlass(key: string): GlassIconName {
  return SECTION_GLASS[key] ?? 'overview';
}
</script>

<template>
  <div
    class="flex w-full flex-col gap-2"
    :class="isCompact ? 'items-center px-0' : 'px-0.5'"
    :data-compact="isCompact ? 'true' : 'false'"
  >
    <!-- Компактный режим: только кнопка разворачивания и быстрые якоря-иконки -->
    <template v-if="isCompact">
      <Button
        v-if="canToggleCompact"
        type="button"
        variant="ghost"
        size="icon-sm"
        data-test="overview-nav-toggle"
        class="shrink-0 text-muted-foreground hover:text-foreground"
        :title="t('Развернуть меню «Виджеты»')"
        :aria-label="t('Развернуть меню виджетов')"
        :aria-expanded="false"
        @click="ov.toggleNavCompact()"
      >
        <PanelLeftOpen class="size-4" />
      </Button>
      <ul class="flex flex-col items-center gap-1" :aria-label="t('Виджеты обзора')">
        <li v-for="sec in sections" :key="sec.key">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            :class="ov.isVisible(sec.key) ? '' : 'opacity-45'"
            :title="`${t(sec.label)}${ov.isVisible(sec.key) ? '' : t(' (скрыт)')}`"
            :aria-label="`${t(sec.label)}${ov.isVisible(sec.key) ? '' : t(' (скрыт)')}`"
            @click="ov.isVisible(sec.key) ? ov.scrollToSection(sec.key) : ov.toggleSection(sec.key)"
          >
            <GlassIcon :name="sectionGlass(sec.key)" :size="19" />
          </Button>
        </li>
      </ul>
    </template>

    <!-- Полный режим: навигатор (клик по строке) + видимость (клик по глазу) -->
    <section v-else>
      <div class="flex items-center justify-between gap-1 px-2 pb-1.5">
        <span class="text-xs font-medium text-muted-foreground"> {{ t('Виджеты') }} </span>
        <div class="flex items-center gap-1.5">
          <span class="text-xs tabular-nums text-muted-foreground">
            {{ visibleCount }} / {{ sections.length }}
          </span>
          <Button
            v-if="canToggleCompact"
            type="button"
            variant="ghost"
            size="icon-xs"
            data-test="overview-nav-toggle"
            class="shrink-0 text-muted-foreground hover:text-foreground"
            :title="t('Свернуть меню «Виджеты» в компактный режим')"
            :aria-label="t('Свернуть меню виджетов')"
            :aria-expanded="true"
            @click="ov.toggleNavCompact()"
          >
            <PanelLeftClose class="size-4" />
          </Button>
        </div>
      </div>
      <div class="flex flex-col gap-0.5">
        <div
          v-for="sec in sections"
          :key="sec.key"
          class="group flex items-center gap-1 rounded-lg transition-colors hover:bg-row-hover"
          :class="ov.isVisible(sec.key) ? '' : 'opacity-55'"
        >
          <Button
            type="button"
            variant="ghost"
            class="h-auto min-w-0 flex-1 justify-start gap-2.5 px-2.5 py-1.5 text-left text-[13px] font-normal hover:bg-transparent"
            @click="ov.scrollToSection(sec.key)"
          >
            <GlassIcon :name="sectionGlass(sec.key)" :size="19" />
            <span class="min-w-0 flex-1 truncate">{{ t(sec.label) }}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="shrink-0 text-muted-foreground hover:text-foreground enabled:aria-[pressed=true]:border-transparent enabled:aria-[pressed=true]:bg-transparent enabled:aria-[pressed=true]:text-muted-foreground enabled:aria-[pressed=true]:hover:bg-surface-hover enabled:aria-[pressed=true]:hover:text-foreground"
            :aria-pressed="ov.isVisible(sec.key)"
            :aria-label="ov.isVisible(sec.key) ? t('Скрыть виджет «{v0}»', { v0: t(sec.label) }) : t('Показать виджет «{v0}»', { v0: t(sec.label) })"
            :title="ov.isVisible(sec.key) ? t('Скрыть виджет') : t('Показать виджет')"
            @click.stop="ov.toggleSection(sec.key)"
          >
            <Eye v-if="ov.isVisible(sec.key)" class="size-4" />
            <EyeOff v-else class="size-4" />
          </Button>
        </div>
      </div>
    </section>
  </div>
</template>
