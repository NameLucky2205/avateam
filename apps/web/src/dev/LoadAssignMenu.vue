<script setup lang="ts">
// Кому отдать задачу: список людей с их загрузкой (GitLab #395). Команда спринта
// сверху, самые свободные первыми; рядом — сколько станет, если взять задачу.
import { computed, ref } from 'vue';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Search } from '@/components/icons';
import type { LoadTask } from '../api';
import { assignChoices, type LoadView } from './people-load';
import PersonAvatar from './PersonAvatar.vue';
import { t } from '@/i18n';

const props = defineProps<{ view: LoadView; task: LoadTask; label: string; busy?: boolean; ghost?: boolean }>();
const emit = defineEmits<{ (e: 'pick', userId: number): void }>();

const query = ref('');
const open = ref(false);
const groups = computed(() => {
  if (!open.value) return [];
  const q = query.value.trim().toLocaleLowerCase('ru');
  const all = assignChoices(props.view, props.task).filter((c) => c.person.name.toLocaleLowerCase('ru').includes(q));
  return [
    { label: t('Команда спринта'), people: all.filter((c) => c.crew) },
    { label: t('Остальные'), people: all.filter((c) => !c.crew) },
  ].filter((g) => g.people.length);
});
/** Вдвоём на задаче: после передачи отвечать станет тот, кто назначен раньше. */
const second = computed(() => {
  const id = props.task.assigneeIds[1];
  return id == null ? null : props.view.rows.find((r) => r.person.userId === id)?.person.name ?? t('второй исполнитель');
});
</script>

<template>
  <DropdownMenu v-model:open="open" @update:open="query = ''">
    <DropdownMenuTrigger as-child>
      <Button
        size="sm" :variant="ghost ? 'ghost' : 'outline'" :disabled="busy || !task.canChange"
        :title="task.canChange ? undefined : t('У вас нет права менять эту задачу')" :data-test="`assign-${task.id}`"
      >{{ busy ? t('Назначаем…') : label }}</Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" :collision-padding="8" class="max-h-96 w-[min(20rem,calc(100vw-1rem))] overflow-y-auto">
      <label class="mx-1 mb-1 mt-1 flex items-center gap-1.5 rounded-md border border-control px-2">
        <Search class="size-3.5 shrink-0 text-muted-foreground" />
        <span class="sr-only">{{ t('Найти человека') }}</span>
        <input v-model="query" class="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none" :placeholder="t('Найти человека')" @keydown.stop>
      </label>
      <p v-if="second" class="px-2.5 pb-1 text-xs text-muted-foreground">{{ t('Отвечать за задачу станет') }} {{ second }}{{ t(': он назначен раньше.') }}</p>
      <template v-for="g in groups" :key="g.label">
        <DropdownMenuLabel class="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{{ g.label }}</DropdownMenuLabel>
        <DropdownMenuItem
          v-for="c in g.people" :key="c.person.userId" :data-test="`assign-to-${c.person.userId}`"
          @select="emit('pick', c.person.userId)"
        >
          <PersonAvatar :name="c.person.name" :kind="c.person.kind === 'agent' ? 'agent' : 'person'" class="size-7 text-[10px]" />
          <span class="min-w-0 flex-1">
            <span class="block truncate">{{ c.person.name }}</span>
            <span class="block truncate text-xs" :class="c.over ? 'text-status-danger-fg' : 'text-muted-foreground'">{{ c.note }}</span>
          </span>
        </DropdownMenuItem>
      </template>
      <p v-if="!groups.length" class="px-2.5 py-3 text-center text-xs text-muted-foreground">{{ t('Никого не нашлось') }}</p>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
