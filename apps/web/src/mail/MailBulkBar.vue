<script setup lang="ts">
// Тулбар массовых действий: появляется над списком при наличии выбранных тредов.
// Однострочный компактный бар (без разрыва в 3 строки на узкой ширине 380px):
// частые действия видны сразу, редкие («Непрочитано», «Закрепить», «Открепить»)
// свёрнуты в меню «Ещё». Подтверждение безвозвратного удаления в Корзине —
// в сторе (use-mail-selection.ts).
import { computed } from 'vue';
import type { MailBatchAction, MailFolderKey, MailLabel } from '../api';
import { Button } from '@/components/ui/button';
import {
  Tooltip, TooltipTrigger, TooltipContent, TooltipProvider,
} from '@/components/ui/tooltip';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import {
  MailOpen, Mail, Star, StarOff, MoreHorizontal,
  FolderInput, X, Loader2, GlassIcon,
} from '@/components/icons';
import MailMoveMenu from './MailMoveMenu.vue';
import MailLabelMenu from './MailLabelMenu.vue';
import MailShelfMenu from './MailShelfMenu.vue';
import { t } from '@/i18n';

const props = defineProps<{
  /** Метки, стоящие у всех выбранных писем: по ним рисуются галочки. */
  assignedIds?: readonly number[];
  count: number;
  busy: boolean;
  labels: MailLabel[];
  currentFolder: MailFolderKey;
}>();

const emit = defineEmits<{
  (e: 'action', action: MailBatchAction, folder?: MailFolderKey): void;
  (e: 'label', payload: { labelId: number; on: boolean }): void;
  (e: 'shelve', category: string | null): void;
  (e: 'clear'): void;
}>();

const inTrash = computed<boolean>(() => props.currentFolder === 'trash');
</script>

<template>
  <TooltipProvider :delay-duration="200">
    <div class="flex flex-nowrap items-center gap-0.5 overflow-x-auto border-b border-border bg-primary/[0.06] px-2 py-1.5">
      <span
        class="mr-1 inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-primary"
        :title="t('Выбрано переписок: {v0}', { v0: count })"
      >
        <span class="grid h-5 min-w-5 place-items-center rounded-full bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">
          {{ count }}
        </span>
      </span>

      <Loader2 v-if="busy" class="size-4 shrink-0 animate-spin text-primary" />

      <span class="mx-0.5 h-4 w-px shrink-0 bg-border"></span>

      <Tooltip>
        <TooltipTrigger as-child>
          <Button type="button" variant="ghost" size="icon-xs" class="size-[30px] shrink-0 text-muted-foreground hover:text-foreground focus-visible:focus-ring-inset" :aria-label="t('Прочитать')" :disabled="busy" @click="emit('action', 'read')">
            <MailOpen class="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{{ t('Прочитать') }}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger as-child>
          <Button type="button" variant="ghost" size="icon-xs" class="size-[30px] shrink-0 text-muted-foreground hover:text-foreground focus-visible:focus-ring-inset" :aria-label="t('В архив')" :disabled="busy" @click="emit('action', 'archive')">
            <GlassIcon name="archive" :size="17" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{{ t('В архив') }}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger as-child>
          <Button type="button" variant="ghost" size="icon-xs" class="size-[30px] shrink-0 text-muted-foreground hover:text-destructive focus-visible:focus-ring-inset" :aria-label="inTrash ? t('Удалить навсегда') : t('В корзину')" :disabled="busy" @click="emit('action', 'trash')">
            <GlassIcon name="trash" :size="17" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{{ inTrash ? t('Удалить навсегда') : t('В корзину') }}</TooltipContent>
      </Tooltip>

      <span class="mx-0.5 h-4 w-px shrink-0 bg-border"></span>

      <!-- Переместить в ▾ -->
      <MailMoveMenu
        :current="currentFolder"
        align="start"
        @move="(f) => emit('action', 'move', f)"
      >
        <Button type="button" variant="ghost" size="icon-xs" class="size-[30px] shrink-0 text-muted-foreground hover:text-foreground focus-visible:focus-ring-inset" :disabled="busy" :title="t('Переместить')" :aria-label="t('Переместить')">
          <FolderInput class="size-4" />
        </Button>
      </MailMoveMenu>

      <!-- Метка ▾ -->
      <MailLabelMenu
        :labels="labels"
        :assigned-ids="props.assignedIds ?? []"
        align="start"
        @toggle="(p) => emit('label', p)"
      >
        <Button type="button" variant="ghost" size="icon-xs" class="size-[30px] shrink-0 text-muted-foreground hover:text-foreground focus-visible:focus-ring-inset" :disabled="busy" :title="t('Метка')" :aria-label="t('Метка')">
          <GlassIcon name="tag" :size="16" />
        </Button>
      </MailLabelMenu>

      <!-- Полка ▾ — разовый перенос, без правила на отправителя -->
      <MailShelfMenu align="start" @shelve="(c) => emit('shelve', c)">
        <Button type="button" variant="ghost" size="icon-xs" class="size-[30px] shrink-0 text-muted-foreground hover:text-foreground focus-visible:focus-ring-inset" :disabled="busy" :title="t('Полка')" :aria-label="t('Полка')">
          <GlassIcon name="inbox" :size="16" />
        </Button>
      </MailShelfMenu>

      <!-- Редкие массовые действия -->
      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <Button type="button" variant="ghost" size="icon-xs" class="size-[30px] shrink-0 text-muted-foreground hover:text-foreground focus-visible:focus-ring-inset" :disabled="busy" :title="t('Ещё действия')" :aria-label="t('Ещё действия')">
            <MoreHorizontal class="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" class="w-44">
          <DropdownMenuItem @select="emit('action', 'unread')">
            <Mail class="size-4" /> {{ t('Непрочитано') }} </DropdownMenuItem>
          <DropdownMenuItem @select="emit('action', 'star')">
            <Star class="size-4" /> {{ t('Закрепить сверху') }} </DropdownMenuItem>
          <DropdownMenuItem @select="emit('action', 'unstar')">
            <StarOff class="size-4" /> {{ t('Открепить') }} </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <span class="flex-1"></span>

      <Tooltip>
        <TooltipTrigger as-child>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="size-[30px] shrink-0 text-muted-foreground hover:text-foreground focus-visible:focus-ring-inset"
            :aria-label="t('Снять выбор')"
            @click="emit('clear')"
          >
            <X class="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{{ t('Снять выбор') }}</TooltipContent>
      </Tooltip>
    </div>
  </TooltipProvider>
</template>
