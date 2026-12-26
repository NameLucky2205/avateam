<script setup lang="ts">
// «Карточки»: порядок карточек в колонке и что на них показывать. Одно меню на доску
// и на экран «Спринт». Настройки личные, хранит их board-display.ts.
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { DISPLAY_GROUPS, SORT_OPTIONS, type DisplaySettings } from './board-display';
import DevSelect from './DevSelect.vue';
import { t } from '@/i18n';

defineProps<{ display: DisplaySettings }>();
const emit = defineEmits<{ (e: 'change', patch: Partial<DisplaySettings>): void }>();
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child><slot /></DropdownMenuTrigger>
    <DropdownMenuContent align="end" class="w-64">
      <!-- Порядок карточек: список, а не тумблер — вариантов три,
           и включены они взаимоисключающе. -->
      <DropdownMenuLabel class="text-xs font-normal uppercase tracking-wide text-muted-foreground"> {{ t('Порядок в колонке') }} </DropdownMenuLabel>
      <div class="px-2 pb-2">
        <DevSelect
          :model-value="display.sort"
          :options="SORT_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))"
          :aria-label="t('Порядок в колонке')"
          class="h-7 w-full rounded border-control bg-background px-2 text-xs shadow-none"
          @update:model-value="(v) => emit('change', { sort: v })"
        />
        <p v-if="display.sort !== 'manual'" class="mt-1 text-xs leading-snug text-muted-foreground"> {{ t('Пока порядок считается сам, перетаскивание карточек по вертикали не видно — ваша раскладка сохранится и вернётся.') }} </p>
      </div>
      <DropdownMenuSeparator />
      <template v-for="(g, gi) in DISPLAY_GROUPS" :key="g.title">
        <DropdownMenuSeparator v-if="gi > 0" />
        <DropdownMenuLabel class="text-xs font-normal uppercase tracking-wide text-muted-foreground">
          {{ t(g.title) }}
        </DropdownMenuLabel>
        <Button
          v-for="item in g.items"
          :key="item.key"
          type="button"
          variant="ghost"
          size="sm"
          class="flex h-auto w-full items-center justify-start gap-2 whitespace-normal rounded-sm px-2 py-1.5 text-left text-sm font-normal hover:bg-muted motion-safe:active:translate-y-0"
          @click.stop="emit('change', { [item.key]: !display[item.key] })"
        >
          <span class="min-w-0 flex-1 text-left">{{ t(item.label) }}</span>
          <span
            class="relative h-4 w-7 shrink-0 rounded-full transition-colors"
            :class="display[item.key] ? 'bg-primary' : 'bg-muted-foreground/25'"
          >
            <span
              class="absolute top-0.5 size-3 rounded-full bg-white shadow transition-[left,transform] duration-150"
              :class="display[item.key] ? 'left-3.5' : 'left-0.5'"
            ></span>
          </span>
        </Button>
      </template>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
