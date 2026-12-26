<script setup lang="ts">
// Выбор исполнителей: один список, галочки, аватарки.
//
// Два жучка сразу.
//
// №51: «Не хватает аватарок у профилей. Это удобно при поиске исполнителя при
// создании таски — более интуитивная и удобная идентификация пользователя».
// Раньше здесь стоял обычный <select>, а в нём не бывает картинок: люди
// различались только строкой имени, и однофамильцы — никак.
//
// №59 и №63: «Должна быть возможность ставить в задачу несколько исполнителей»
// и «Выбор нескольких исполнителей из одного списка сразу». Несколько
// исполнителей задача держала и раньше, но добавлялись они по одному: выбрал —
// список закрылся — открыл заново.
//
// Поэтому: список не закрывается после выбора, отмеченные помечены галочкой, а
// поиск нужен потому, что людей и агентов в аккаунте под три десятка.
import { computed, ref } from 'vue';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Check, Search } from '@/components/icons';
import { pickerGroups, personLabel, isAgent, type Person } from '../lib/people';
import PersonAvatar from './PersonAvatar.vue';
import { t } from '@/i18n';

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<{
  people: readonly Person[];
  /** Кто уже назначен — у них галочка. */
  selected: readonly number[];
  /** Подпись кнопки, когда никого не выбрано (или когда showSelected === false). */
  placeholder?: string;
  /** Список длинный — с какого числа людей показывать поиск. */
  searchFrom?: number;
  /** Показывать ли на самой кнопке аватарки и имя выбранных (false — когда чипы уже нарисованы рядом). */
  showSelected?: boolean;
}>(), {
  searchFrom: 8,
  showSelected: true,
});

const resolvedPlaceholder = computed(() => props.placeholder ?? t('Исполнители'));

const emit = defineEmits<{
  /** Отметить или снять одного — вызывающий решает, что с этим делать. */
  (e: 'toggle', id: number): void;
}>();

const query = ref('');

const groups = computed(() => {
  const q = query.value.trim().toLowerCase();
  return pickerGroups(props.people, { selected: props.selected })
    .map((g) => ({
      ...g,
      people: q ? g.people.filter((p) => personLabel(p).toLowerCase().includes(q)) : g.people,
    }))
    .filter((g) => g.people.length > 0);
});

const total = computed(() => props.people.length);

const label = computed<string>(() => {
  if (!props.showSelected) return resolvedPlaceholder.value;
  const picked = props.people.filter((p) => props.selected.includes(p.id));
  if (picked.length === 0) return resolvedPlaceholder.value;
  if (picked.length === 1) return personLabel(picked[0]!);
  return t('Выбрано: {v0}', { v0: picked.length });
});
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <Button
        v-bind="$attrs"
        type="button"
        variant="outline"
        size="xs"
        :class="[
          'min-h-6 min-w-0 max-w-full justify-start gap-1.5 rounded-md bg-background px-2 font-normal shadow-none hover:bg-surface-hover hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-1/2',
          showSelected && selected.length ? 'text-foreground' : 'text-muted-foreground',
        ]"
      >
        <!-- Аватарки выбранных прямо на кнопке: видно, на ком задача, не
             открывая список. -->
        <span v-if="showSelected && selected.length" class="flex shrink-0 -space-x-1.5">
          <PersonAvatar
            v-for="p in people.filter((x) => selected.includes(x.id)).slice(0, 3)"
            :key="p.id"
            :name="personLabel(p)"
            :kind="isAgent(p) ? 'agent' : 'person'"
            class="size-4 border border-background text-[8px]"
            :title="personLabel(p)"
          />
        </span>
        <span class="min-w-0 truncate">{{ label }}</span>
      </Button>
    </DropdownMenuTrigger>

    <DropdownMenuContent align="start" class="max-h-80 w-64 overflow-y-auto">
      <div v-if="total >= searchFrom" class="px-2 pb-1 pt-1.5">
        <div class="flex items-center gap-1.5 rounded border border-border px-1.5">
          <Search class="size-3 shrink-0 text-muted-foreground" />
          <input
            v-model="query"
            class="h-6 min-w-0 flex-1 bg-transparent text-xs outline-none"
            :placeholder="t('Найти человека')"
            @keydown.stop
          />
        </div>
      </div>

      <template v-for="(g, gi) in groups" :key="g.key">
        <DropdownMenuSeparator v-if="gi > 0" />
        <DropdownMenuLabel class="text-xs font-normal uppercase tracking-wide text-muted-foreground">
          {{ g.label }}
        </DropdownMenuLabel>
        <!-- @select.prevent: список остаётся открытым, чтобы отметить сразу
             нескольких — ровно то, о чём просили в жучке №63. -->
        <DropdownMenuItem
          v-for="p in g.people"
          :key="p.id"
          class="gap-2"
          @select.prevent="emit('toggle', p.id)"
        >
          <Check class="size-3.5 shrink-0" :class="selected.includes(p.id) ? 'opacity-100' : 'opacity-0'" />
          <PersonAvatar :name="personLabel(p)" :kind="isAgent(p) ? 'agent' : 'person'" class="size-5 text-[9px]" />
          <span class="min-w-0 flex-1 truncate">{{ personLabel(p) }}</span>
        </DropdownMenuItem>
      </template>

      <p v-if="groups.length === 0" class="px-2 py-3 text-center text-xs text-muted-foreground"> {{ t('Никого не нашлось') }} </p>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
