<script setup lang="ts">
// Полоса пунктов раздела: верхний уровень и экраны проекта (GitLab #387).
//
// Клавиши и роли — как у вкладок карточки проекта: стрелки, Home и End ходят по
// пунктам. Открывает пункт Enter или пробел, а не сама стрелка: за пунктом целый
// экран со своими запросами и шагом в истории браузера.
//
// На узком экране полоса прокручивается вбок, а не переносится: перенос в три
// строки съедал бы доску. Текущий пункт подводится в видимую часть сам.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Button } from '@/components/ui/button';
import type { DevScreen } from './board-start';
import type { NavItem } from './dev-nav';

const props = defineProps<{ items: readonly NavItem[]; current: DevScreen; label: string; panelId: string; name: string }>();
const emit = defineEmits<{ (e: 'open', key: DevScreen): void }>();

const root = ref<HTMLElement | null>(null);
const canScrollLeft = ref(false);
const canScrollRight = ref(false);
const isProject = computed(() => props.name === 'project');
const tabs = (): HTMLButtonElement[] => [...(root.value?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];

function updateOverflow(): void {
  const box = root.value;
  if (!box) {
    canScrollLeft.value = false;
    canScrollRight.value = false;
    return;
  }
  canScrollLeft.value = box.scrollLeft > 2;
  canScrollRight.value = box.scrollLeft + box.clientWidth < box.scrollWidth - 2;
}

function onKeydown(event: KeyboardEvent): void {
  const list = tabs();
  const index = list.indexOf(event.currentTarget as HTMLButtonElement);
  const target = new Map([
    ['ArrowRight', (index + 1) % list.length], ['ArrowLeft', (index + list.length - 1) % list.length],
    ['Home', 0], ['End', list.length - 1],
  ]).get(event.key);
  if (target == null) return;
  event.preventDefault();
  list[target]?.focus();
}

/** Текущего пункта в полосе может не быть — тогда с клавиатуры входят в первый. */
function tabIndex(item: NavItem, index: number): number {
  const known = props.items.some((i) => i.key === props.current);
  return (known ? item.key === props.current : index === 0) ? 0 : -1;
}

async function reveal(): Promise<void> {
  await nextTick();
  const box = root.value;
  const tab = box?.querySelector<HTMLElement>('[aria-selected="true"]');
  if (box && tab) {
    // Двигаем только саму полосу: scrollIntoView сдвинул бы и страницу.
    const left = tab.offsetLeft - box.offsetLeft;
    if (left < box.scrollLeft) box.scrollLeft = left - 8;
    else if (left + tab.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = left + tab.offsetWidth - box.clientWidth + 8;
  }
  updateOverflow();
}

let resizeObserver: ResizeObserver | null = null;
onMounted(() => {
  void reveal();
  if (typeof ResizeObserver !== 'undefined' && root.value) {
    resizeObserver = new ResizeObserver(updateOverflow);
    resizeObserver.observe(root.value);
  }
});
onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
});
watch(() => [props.current, props.items.map((i) => `${i.label}${i.count ?? ''}`).join('|')], reveal);
</script>

<template>
  <!-- L1 (top) — спокойная сегментированная полоса; L2 (project) — чистые подчёркнутые вкладки с индикатором прокрутки (TEAM-030). -->
  <div class="relative min-w-0">
    <div
      ref="root"
      role="tablist"
      :aria-label="label"
      :data-test="`dev-nav-${name}`"
      class="flex min-w-0 items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      :class="isProject
        ? 'gap-1'
        : 'inline-flex max-w-full gap-0.5 rounded-lg border border-border/60 bg-muted/50 p-0.5'"
      @scroll="updateOverflow"
    >
      <Button
        v-for="(item, index) in items"
        :id="`dev-nav-${name}-${item.key}`"
        :key="item.key"
        type="button"
        variant="ghost"
        size="xs"
        role="tab"
        :aria-selected="item.key === current"
        :aria-controls="panelId"
        :tabindex="tabIndex(item, index)"
        :title="item.hint"
        :data-test="`dev-nav-${name}-${item.key}`"
        class="h-auto shrink-0 gap-0 text-xs font-medium transition-colors focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
        :class="isProject
          ? [
            'rounded-none border-0 border-b-2 px-2.5 py-1.5 hover:bg-transparent active:bg-transparent',
            item.key === current
              ? 'border-primary font-semibold text-primary'
              : 'border-transparent text-muted-foreground hover:border-border hover:text-foreground',
          ]
          : [
            'rounded-md border-0 px-2.5 py-1',
            item.key === current
              ? 'bg-background font-semibold text-foreground shadow-xs hover:bg-background'
              : 'text-muted-foreground hover:bg-background/60 hover:text-foreground',
          ]"
        @keydown="onKeydown"
        @click="emit('open', item.key)"
      ><span>{{ item.label }}</span><span v-if="item.count != null" class="tabular-nums" data-test="nav-count"> · {{ item.count }}</span></Button>
    </div>
    <span
      v-if="canScrollLeft"
      aria-hidden="true"
      class="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-background to-transparent"
    />
    <span
      v-if="canScrollRight"
      aria-hidden="true"
      class="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-background to-transparent"
    />
  </div>
</template>
