<script setup lang="ts">
// Переиспользуемое меню «Переместить в ▾» (папки inbox/archive/trash и др.).
// Используется в ридере ветки, в карточке письма и в баре массовых действий.
// Эмитит выбранную папку наверх — вызывающий решает single move / batch move.
// Триггер передаётся через слот, чтобы вписать кнопку в любой контекст.
import type { MailFolderKey } from '../api';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { folderMeta } from './mail-types';
import { moveTargetsExcept } from './mail-labels';
import { t } from '@/i18n';

const props = defineProps<{
  current?: MailFolderKey | null;
  align?: 'start' | 'end';
}>();

const emit = defineEmits<{ (e: 'move', folder: MailFolderKey): void }>();

const targets = () => moveTargetsExcept(props.current);
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <slot />
    </DropdownMenuTrigger>
    <DropdownMenuContent :align="align ?? 'end'" class="w-48">
      <DropdownMenuLabel>{{ t('Переместить в') }}</DropdownMenuLabel>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        v-for="t in targets()"
        :key="t.key"
        @select="emit('move', t.key)"
      >
        <component :is="folderMeta(t.key).icon" class="size-4" />
        <span>{{ t.label }}</span>
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
