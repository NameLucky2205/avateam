<script setup lang="ts">
// «Все исполнители»: отбор по нескольким людям, агенты отдельной группой
// (GitLab #142). Один на доску и на экран «Спринт».
import { computed } from 'vue';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Check } from '@/components/icons';
import { assigneeFilterGroups, isAgent, personLabel, type Person } from '../lib/people';
import PersonAvatar from './PersonAvatar.vue';
import { t } from '@/i18n';

const props = defineProps<{ users: Person[] }>();
const picked = defineModel<number[]>({ required: true });

const groups = computed(() => assigneeFilterGroups(props.users));
/** Подпись выбранного — по общему правилу (имя, иначе логин), как в самом списке. */
const label = computed(() => {
  if (picked.value.length === 0) return t('Все исполнители');
  if (picked.value.length > 1) return t('Исполнителей: {v0}', { v0: picked.value.length });
  const chosen = props.users.find((u) => u.id === picked.value[0]);
  return chosen ? personLabel(chosen) : t('Исполнитель');
});
function toggle(id: number): void {
  picked.value = picked.value.includes(id) ? picked.value.filter((x) => x !== id) : [...picked.value, id];
}
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child><slot :label="label" :active="picked.length > 0" /></DropdownMenuTrigger>
    <DropdownMenuContent align="start" class="max-h-80 w-56 overflow-y-auto">
      <DropdownMenuItem v-if="picked.length" class="text-muted-foreground" @select.prevent="picked = []">{{ t('Сбросить выбор') }}</DropdownMenuItem>
      <DropdownMenuSeparator v-if="picked.length" />
      <template v-for="g in groups" :key="g.key">
        <DropdownMenuLabel class="text-xs font-normal uppercase tracking-wide text-muted-foreground">{{ g.label }}</DropdownMenuLabel>
        <DropdownMenuItem v-for="u in g.people" :key="u.id" @select.prevent="toggle(u.id)">
          <Check class="size-3.5" :class="picked.includes(u.id) ? 'opacity-100' : 'opacity-0'" />
          <!-- Аватарка, как везде в выборе людей: однофамильцев в
               списке иначе не различить (жучок №51). -->
          <PersonAvatar :name="personLabel(u)" :kind="isAgent(u) ? 'agent' : 'person'" class="size-6 text-xs" />
          <span class="min-w-0 flex-1 truncate">{{ personLabel(u) }}</span>
        </DropdownMenuItem>
      </template>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
