<script setup lang="ts">
// Легенда обозначений под доской «Разработки» (GitLab #338). Два слоя:
// краткая строка — серьёзность (цвет только у P0 и P1), связи блокировки и
// метки GitLab; «Все обозначения» — подробный разбор карточки, состав которого
// считает board-legend.ts из тех же функций, что рисуют саму карточку.

import { computed, ref } from 'vue';
import { Button } from '@/components/ui/button';
import { CalendarClock, CheckCircle2, ChevronDown, ChevronRight, Circle, HelpCircle, Info, Phone, Users2, X } from '@/components/icons';
import { severityBadgeClass } from './board-cards';
import { legendGroups, type LegendOptions } from './board-legend';
import DevTag from './DevTag.vue';
import PersonAvatar from './PersonAvatar.vue';
import PriorityMark from './PriorityMark.vue';
import { t } from '@/i18n';

const props = defineProps<LegendOptions>();

// По умолчанию легенда скрыта за компактной кнопкой «?», чтобы не отнимать
// 36px снизу у доски; явное раскрытие ('0') и подробности ('1') запоминаются.
const COLLAPSED_KEY = 'avateam.dev.legend-collapsed';
const DETAILS_KEY = 'avateam.dev.legend-details';
const expanded = ref(localStorage.getItem(COLLAPSED_KEY) === '0');
const details = ref(localStorage.getItem(DETAILS_KEY) === '1');
function toggle(): void {
  expanded.value = !expanded.value;
  localStorage.setItem(COLLAPSED_KEY, expanded.value ? '0' : '1');
}
function toggleDetails(): void {
  details.value = !details.value;
  localStorage.setItem(DETAILS_KEY, details.value ? '1' : '0');
}

const groups = computed(() => legendGroups(props));
const ICONS = { done: CheckCircle2, todo: Circle, call: Phone, meet: Users2, date: CalendarClock } as const;
</script>

<template>
  <Button
    v-if="!expanded"
    type="button"
    variant="outline"
    size="icon-xs"
    data-test="board-legend-toggle"
    :aria-expanded="false"
    :aria-label="t('Легенда обозначений')"
    :title="t('Легенда обозначений')"
    class="absolute bottom-2 right-2 z-10 rounded-full border-border/80 bg-background/95 text-muted-foreground shadow-sm backdrop-blur-sm hover:border-border hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
    @click="toggle"
  >
    <HelpCircle class="size-3.5" aria-hidden="true" />
  </Button>

  <footer
    v-else
    data-test="board-legend"
    class="mt-1 shrink-0 rounded-md border border-border/70 bg-muted/25 px-2.5 py-1.5 text-xs text-muted-foreground"
  >
    <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        data-test="board-legend-toggle"
        :aria-expanded="true"
        class="h-auto min-h-6 gap-1 px-0 py-0 text-xs font-medium text-foreground/80 hover:bg-transparent hover:text-foreground active:bg-transparent [&_svg:not(.v5b-glass-icon)]:size-3.5"
        @click="toggle"
      >
        <ChevronDown class="size-3.5" aria-hidden="true" />
        <Info class="!size-3" aria-hidden="true" />
        <span>{{ t('Легенда') }}</span>
      </Button>

      <!-- Серьёзность: цвет только у P0 и P1 -->
      <span class="inline-flex flex-wrap items-center gap-1.5" data-test="legend-severity">
        <span class="font-medium text-foreground/70">{{ t('Серьёзность:') }}</span>
        <span class="inline-flex items-center gap-1">
          <span class="rounded border px-1 py-px text-xs" :class="severityBadgeClass('P0')">P0</span>
          <span>{{ t('критичный') }}</span>
        </span>
        <span class="inline-flex items-center gap-1">
          <span class="rounded border px-1 py-px text-xs" :class="severityBadgeClass('P1')">P1</span>
          <span>{{ t('высокий') }}</span>
        </span>
        <span class="inline-flex items-center gap-1">
          <span class="rounded border px-1 py-px text-xs" :class="severityBadgeClass('P2')">P2–P3</span>
          <span>{{ t('средний / низкий') }}</span>
        </span>
      </span>

      <!-- Связи блокировки -->
      <span class="inline-flex flex-wrap items-center gap-1.5" data-test="legend-blockers">
        <span class="font-medium text-foreground/70">{{ t('Связи:') }}</span>
        <span class="inline-flex items-center gap-1">
          <DevTag small tone="danger">{{ t('Ждёт AVA-…') }}</DevTag>
          <span>{{ t('заблокирована') }}</span>
        </span>
        <span class="inline-flex items-center gap-1">
          <DevTag small tone="warning">{{ t('Блокирует N') }}</DevTag>
          <span>{{ t('держит задачи') }}</span>
        </span>
      </span>

      <!-- GitLab: MR, CI, выкладка и сбой выкладки -->
      <span class="inline-flex flex-wrap items-center gap-1.5" data-test="legend-gitlab">
        <span class="font-medium text-foreground/70">GitLab:</span>
        <span class="inline-flex items-center gap-1">
          <span class="rounded bg-status-info-bg px-1 py-px text-xs font-medium text-status-info-fg">MR</span>
          <span>/</span>
          <span class="rounded bg-status-success-bg px-1 py-px text-xs font-medium text-status-success-fg">{{ t('MR влит') }}</span>
        </span>
        <span class="inline-flex items-center gap-1">
          <span class="rounded bg-status-success-bg px-1 py-px text-xs font-medium text-status-success-fg">●</span>
          <span>CI</span>
        </span>
        <span class="inline-flex items-center gap-1">
          <span class="rounded bg-status-info-bg px-1 py-px text-xs font-medium text-status-info-fg">test</span>
          <span>/</span>
          <span class="rounded bg-status-success-bg px-1 py-px text-xs font-medium text-status-success-fg">prod</span>
          <span>{{ t('выложено') }}</span>
        </span>
        <span class="inline-flex items-center gap-1">
          <span class="rounded bg-status-danger-bg px-1 py-px text-xs font-medium text-status-danger-fg">{{ t('Сбой выкладки') }}</span>
        </span>
      </span>

      <!-- Подробный разбор: всё, что бывает на карточке при текущем «Виде» -->
      <span class="ml-auto inline-flex items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-test="board-legend-details-toggle"
          :aria-expanded="details"
          class="h-auto min-h-6 gap-1 rounded px-1 py-0 text-xs font-medium text-foreground/80 hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
          @click="toggleDetails"
        >
          <ChevronDown v-if="details" class="size-3.5" aria-hidden="true" />
          <ChevronRight v-else class="size-3.5" aria-hidden="true" />
          <span>{{ t('Все обозначения') }}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          :aria-label="t('Скрыть легенду')"
          :title="t('Скрыть легенду')"
          class="size-6 rounded text-muted-foreground hover:bg-muted hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
          @click="toggle"
        >
          <X class="size-3.5" aria-hidden="true" />
        </Button>
      </span>
    </div>

    <!-- Высота ограничена: раскрытые подробности не вытесняют колонки доски. -->
    <div
      v-if="details"
      class="mt-1.5 max-h-[30vh] space-y-2 overflow-y-auto overscroll-contain border-t border-border/70 pt-1.5"
      data-test="board-legend-body"
    >
      <section v-for="g in groups" :key="g.key" :data-legend-group="g.key" class="min-w-0">
        <h3 class="mb-1 font-medium text-foreground/80">{{ g.title }}</h3>
        <ul class="flex flex-wrap items-center gap-x-5 gap-y-1">
          <li
            v-for="item in g.items"
            :key="item.key"
            :data-legend-item="item.key"
            class="flex min-w-0 items-center gap-1.5"
          >
            <span class="flex shrink-0 items-center">
              <span
                v-if="item.sample.kind === 'fill'"
                class="flex h-4 w-8 items-center justify-center rounded border border-border bg-background"
                :style="item.sample.style"
              ><PriorityMark :priority="item.sample.priority" aria-hidden="true" /></span>
              <DevTag small v-else-if="item.sample.kind === 'tag'" :tone="item.sample.tone">{{ item.sample.label }}</DevTag>
              <span
                v-else-if="item.sample.kind === 'badge'"
                class="rounded px-1 py-px text-xs font-medium"
                :class="item.sample.class"
                :style="item.sample.style"
              >{{ item.sample.label }}</span>
              <PersonAvatar v-else-if="item.sample.kind === 'avatar'" :name="item.sample.name" class="size-6 text-xs" />
              <span
                v-else-if="item.sample.kind === 'icon'"
                class="inline-flex items-center gap-1 text-xs"
                :class="item.sample.class"
              >
                <component :is="ICONS[item.sample.icon]" class="size-3.5" />
                <template v-if="item.sample.label">{{ item.sample.label }}</template>
              </span>
              <span v-else class="mt-1 h-1 w-12 overflow-hidden rounded-full bg-muted">
                <span class="block h-full w-1/2 rounded-full bg-primary/70"></span>
              </span>
            </span>
            <span class="min-w-0">{{ item.text }}</span>
          </li>
        </ul>
      </section>
    </div>
  </footer>
</template>
