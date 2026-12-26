<script setup lang="ts">
// Меню «Полка ▾»: разовый перенос писем на полку (Переписка / Соцсети /
// Рассылки / Уведомления) плюс возврат под автоматический разбор.
//
// Отличается от правила: правило действует на всё от отправителя и впредь,
// а это меню двигает именно выбранные письма. Перенесённые вручную письма
// помечаются на сервере, и правила их больше не трогают — иначе первое же
// правило молча отменяет решение человека.
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { Wand2 } from '@/components/icons';
import { CATEGORY_LABELS } from './mail-filters';
import { t } from '@/i18n';

defineProps<{ align?: 'start' | 'end' }>();

const emit = defineEmits<{ (e: 'shelve', category: string | null): void }>();
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <slot />
    </DropdownMenuTrigger>
    <DropdownMenuContent :align="align ?? 'end'" class="w-56">
      <DropdownMenuLabel>{{ t('Положить на полку') }}</DropdownMenuLabel>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        v-for="c in CATEGORY_LABELS"
        :key="c.value"
        @select.prevent="emit('shelve', c.value)"
      >
        {{ t(c.label) }}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem @select.prevent="emit('shelve', null)">
        <Wand2 class="size-4 opacity-70" /> {{ t('Определять автоматически') }} </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
