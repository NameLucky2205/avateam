<script setup lang="ts">
// Переиспользуемое меню «Метка ▾»: список меток с галочкой назначения.
// Клик по метке переключает её для цели (письмо / выделенные треды) — эмитит
// (labelId, on). Состояние галочки приходит снаружи через assignedIds:
//   - письмо: его labelIds;
//   - массово: множество назначенных «всем/частично» (галочка = «есть у всех»).
// Триггер — через слот. Внизу подсказка, если меток ещё нет.
import { computed } from 'vue';
import type { MailLabel } from '../api';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { Check, Tag } from '@/components/icons';
import { labelColor } from './mail-labels';
import { t } from '@/i18n';

const props = defineProps<{
  labels: MailLabel[];
  assignedIds: readonly number[];
  partialIds?: readonly number[];
  align?: 'start' | 'end';
}>();

const emit = defineEmits<{ (e: 'toggle', payload: { labelId: number; on: boolean }): void }>();

const assigned = computed(() => new Set(props.assignedIds));
const partial = computed(() => new Set(props.partialIds ?? []));

function onToggle(label: MailLabel): void {
  // Если назначено всем — снимаем; иначе (нет/частично) — назначаем всем.
  const on = !assigned.value.has(label.id);
  emit('toggle', { labelId: label.id, on });
}
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <slot />
    </DropdownMenuTrigger>
    <DropdownMenuContent :align="align ?? 'end'" class="max-h-72 w-56 overflow-y-auto">
      <DropdownMenuLabel>{{ t('Метки') }}</DropdownMenuLabel>
      <DropdownMenuSeparator />
      <template v-if="labels.length">
        <DropdownMenuItem
          v-for="l in labels"
          :key="l.id"
          @select.prevent="onToggle(l)"
        >
          <span
            class="grid size-4 shrink-0 place-items-center"
          >
            <Check
              v-if="assigned.has(l.id)"
              class="size-4 text-primary"
            />
            <span
              v-else-if="partial.has(l.id)"
              class="size-2 rounded-sm bg-primary/50"
            ></span>
          </span>
          <span
            class="size-2.5 shrink-0 rounded-full"
            :style="{ backgroundColor: labelColor(l) }"
          ></span>
          <span class="min-w-0 flex-1 truncate">{{ l.name }}</span>
        </DropdownMenuItem>
      </template>
      <div v-else class="px-2 py-3 text-center text-xs text-muted-foreground">
        <Tag class="mx-auto mb-1 size-4 opacity-60" /> {{ t('Меток пока нет') }} </div>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
