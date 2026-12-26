<script setup lang="ts">
// Выбор одного человека в карточке записи: исполнитель, поле типа «Сотрудник».
//
// Жучки №113 и №181: «+ исполнитель» открывал длинный список без поиска, и
// первыми в нём шли ИИ-агенты; поле «Пользователи» вовсе было свободным текстом,
// а сервер ждёт id сотрудника — и отвечал «должно быть ссылкой (id записи)».
// Здесь один выбор на оба места: поиск по имени и логину, сотрудники выше
// агентов, заблокированные не показываются (lib/people.ts).
import { computed, ref } from 'vue';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { Bot, Search } from '@/components/icons';
import { pickerGroups, personLabel, isAgent, type Person } from '../lib/people';
import { t } from '@/i18n';

const props = defineProps<{
  people: readonly Person[];
  includeNonAssignable?: boolean;
  /** Кого не предлагать: уже назначенных. */
  exclude?: readonly number[];
  /** Заголовок списка: «Добавить исполнителя», «Пользователи». */
  title: string;
}>();

const emit = defineEmits<{ (e: 'pick', id: number): void }>();

const query = ref('');

const groups = computed(() => pickerGroups(props.people, {
  exclude: props.exclude ?? [],
  peopleFirst: true,
  includeNonAssignable: props.includeNonAssignable,
  query: query.value,
}));

function onOpenChange(open: boolean): void {
  if (!open) query.value = '';
}
</script>

<template>
  <DropdownMenu @update:open="onOpenChange">
    <DropdownMenuTrigger as-child>
      <slot />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" class="max-h-80 w-64 overflow-y-auto">
      <DropdownMenuLabel>{{ title }}</DropdownMenuLabel>
      <div class="px-2 pb-1.5">
        <div class="flex items-center gap-1.5 rounded border border-border px-1.5">
          <Search class="size-3 shrink-0 text-muted-foreground" />
          <!-- keydown.stop: иначе меню перехватывает буквы как поиск по пунктам
               и фокус уходит из поля после первой же буквы. -->
          <input
            v-model="query"
            class="h-7 min-w-0 flex-1 bg-transparent text-xs outline-none"
            :placeholder="t('Имя или фамилия')"
            :aria-label="t('Найти человека')"
            @keydown.stop
          />
        </div>
      </div>
      <template v-for="(g, gi) in groups" :key="g.key">
        <DropdownMenuSeparator v-if="gi > 0" />
        <DropdownMenuLabel class="text-xs font-normal text-muted-foreground">{{ g.label }}</DropdownMenuLabel>
        <DropdownMenuItem
          v-for="u in g.people" :key="u.id"
          class="gap-1.5"
          @select="emit('pick', u.id)"
        >
          <Bot v-if="isAgent(u)" class="size-3.5 text-muted-foreground" />
          {{ personLabel(u) }}
        </DropdownMenuItem>
      </template>
      <p v-if="!groups.length" class="px-2 py-3 text-center text-xs text-muted-foreground">
        {{ query.trim() ? t('Никого не нашлось') : t('Все добавлены') }}
      </p>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
