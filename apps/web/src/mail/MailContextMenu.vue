<script setup lang="ts">
// Меню правой кнопки на строке списка писем.
//
// До этого правая кнопка отдавала меню браузера — бесполезное в почте. Берём
// готовый примитив reka-ui: он сам ставит меню под курсор, не даёт вылезти за
// край экрана, закрывается по щелчку вне и Escape, ходит стрелками.
//
// Меню работает по той ветке, на которой его вызвали, и не трогает выделение
// галочками — иначе случайный щелчок стирал бы набранный список.
//
// Само полотно меню (и подменю) оформлено глобальными классами Tailwind, а не
// scoped-стилями: контент уезжает в портал на <body>, и атрибут data-v до него
// не доходит — фон, рамка и отступы просто не применялись, меню выходило
// прозрачным поверх списка писем. Вложенные пункты остаются на scoped-классах:
// они рождаются в слоте и scope получают.
import { computed } from 'vue';
import {
  ContextMenuRoot, ContextMenuTrigger, ContextMenuPortal, ContextMenuContent,
  ContextMenuItem, ContextMenuLabel, ContextMenuSeparator,
  ContextMenuSub, ContextMenuSubTrigger, ContextMenuSubContent,
} from 'reka-ui';
import {
  MailOpen, Mail, Star, StarOff, Archive, Trash2, ExternalLink,
  FolderInput, Inbox, Wand2, ChevronRight, Filter,
} from '@/components/icons';
import type { MailBatchAction, MailFolderKey, MailLabel, MailThread } from '../api';
import { useMail } from './use-mail';
import { CATEGORY_LABELS } from './mail-filters';
import { folderMeta } from './mail-types';
import { moveTargetsExcept } from './mail-labels';
import { openPromptDialog } from '@/lib/confirm-dialog';
import { t } from '@/i18n';

const props = defineProps<{ thread: MailThread; labels: MailLabel[] }>();
const mail = useMail();

async function createPersonalShelf(): Promise<void> {
  const raw = await openPromptDialog({
    title: t('Новая метка'),
    message: t('Введите название новой метки:'),
    placeholder: t('Название метки'),
    required: true,
    confirmLabel: t('Создать'),
  });
  const name = raw?.trim();
  if (name) void mail.createLabel(name, '#3b82f6');
}

const emit = defineEmits<{
  (e: 'open'): void;
  (e: 'open-full'): void;
  (e: 'act', action: MailBatchAction, folder?: MailFolderKey): void;
  (e: 'shelve', category: string | null): void;
  (e: 'rule', payload: { email: string; category: string }): void;
  (e: 'label-rule', payload: { email: string; labelId: number }): void;
  (e: 'label-one', labelId: number): void;
}>();

// Папку, в которой ветка уже лежит, в списке переноса не показываем.
const moveTargets = () => moveTargetsExcept(props.thread.folder);
const inTrash = computed<boolean>(() => mail.activeFolder?.value === 'trash' || props.thread.folder === 'trash');

const senderEmail = (): string => props.thread.last.email;
</script>

<template>
  <!-- Меню строки не скрывает весь #app и не блокирует фон: средства
       доступности браузера должны видеть почту и выбранные письма. -->
  <ContextMenuRoot :modal="false">
    <ContextMenuTrigger as-child>
      <slot />
    </ContextMenuTrigger>
    <ContextMenuPortal>
      <ContextMenuContent
        class="z-[var(--z-popover,70)] min-w-48 overflow-hidden rounded-popover border border-border bg-popover p-1 text-popover-foreground shadow-popover"
      >
        <ContextMenuItem class="ctx-item" @select="emit('open')">
          <MailOpen class="size-4 opacity-70" /> {{ t('Открыть') }} </ContextMenuItem>
        <ContextMenuItem class="ctx-item" @select="emit('open-full')">
          <ExternalLink class="size-4 opacity-70" /> {{ t('Открыть в окне') }} </ContextMenuItem>

        <ContextMenuSeparator class="ctx-sep" />

        <ContextMenuItem
          v-if="thread.unread > 0"
          class="ctx-item"
          @select="emit('act', 'read')"
        >
          <MailOpen class="size-4 opacity-70" /> {{ t('Прочитано') }} </ContextMenuItem>
        <ContextMenuItem v-else class="ctx-item" @select="emit('act', 'unread')">
          <Mail class="size-4 opacity-70" /> {{ t('Непрочитано') }} </ContextMenuItem>
        <ContextMenuItem
          v-if="!thread.starred"
          class="ctx-item"
          @select="emit('act', 'star')"
        >
          <Star class="size-4 opacity-70" /> {{ t('Закрепить сверху') }} </ContextMenuItem>
        <ContextMenuItem v-else class="ctx-item" @select="emit('act', 'unstar')">
          <StarOff class="size-4 opacity-70" /> {{ t('Открепить') }} </ContextMenuItem>

        <ContextMenuSeparator class="ctx-sep" />

        <!-- Разово: двигаем эту ветку -->
        <ContextMenuSub>
          <ContextMenuSubTrigger class="ctx-item">
            <Inbox class="size-4 opacity-70" />
            <span class="flex-1">{{ t('Положить на полку') }}</span>
            <ChevronRight class="size-3.5 opacity-60" />
          </ContextMenuSubTrigger>
          <ContextMenuPortal>
            <ContextMenuSubContent
              class="z-[var(--z-popover,70)] min-w-48 overflow-hidden rounded-popover border border-border bg-popover p-1 text-popover-foreground shadow-popover"
            >
              <ContextMenuItem
                v-for="c in CATEGORY_LABELS"
                :key="c.value"
                class="ctx-item"
                @select="emit('shelve', c.value)"
              >{{ t(c.label) }}</ContextMenuItem>
              <ContextMenuSeparator v-if="labels.length" class="ctx-sep" />
              <ContextMenuLabel v-if="labels.length" class="ctx-label">{{ t('Метки') }}</ContextMenuLabel>
              <ContextMenuItem v-for="l in labels" :key="`one-label-${l.id}`" class="ctx-item" @select="emit('label-one', l.id)">{{ l.name }}</ContextMenuItem>
              <ContextMenuItem class="ctx-item" @select="createPersonalShelf">{{ t('+ Создать метку') }}</ContextMenuItem>
              <ContextMenuSeparator class="ctx-sep" />
              <ContextMenuItem class="ctx-item" @select="emit('shelve', null)">
                <Wand2 class="size-4 opacity-70" /> {{ t('Определять автоматически') }} </ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuPortal>
        </ContextMenuSub>

        <!-- Правило: всё от этого отправителя и впредь -->
        <ContextMenuSub>
          <ContextMenuSubTrigger class="ctx-item">
            <Filter class="size-4 opacity-70" />
            <span class="flex-1">{{ t('Всегда класть в полку') }}</span>
            <ChevronRight class="size-3.5 opacity-60" />
          </ContextMenuSubTrigger>
          <ContextMenuPortal>
            <ContextMenuSubContent
              class="z-[var(--z-popover,70)] min-w-48 overflow-hidden rounded-popover border border-border bg-popover p-1 text-popover-foreground shadow-popover"
            >
              <ContextMenuLabel class="ctx-label"> {{ t('Все письма от') }} {{ senderEmail() }}
              </ContextMenuLabel>
              <ContextMenuSeparator class="ctx-sep" />
              <ContextMenuItem
                v-for="c in CATEGORY_LABELS"
                :key="c.value"
                class="ctx-item"
                @select="emit('rule', { email: senderEmail(), category: c.value })"
              >{{ t(c.label) }}</ContextMenuItem>
              <ContextMenuSeparator v-if="labels.length" class="ctx-sep" />
              <ContextMenuLabel v-if="labels.length" class="ctx-label">{{ t('Метки') }}</ContextMenuLabel>
              <ContextMenuItem v-for="l in labels" :key="`rule-label-${l.id}`" class="ctx-item" @select="emit('label-rule', { email: senderEmail(), labelId: l.id })">{{ l.name }}</ContextMenuItem>
              <ContextMenuSeparator class="ctx-sep" />
              <ContextMenuItem class="ctx-item" @select="createPersonalShelf">{{ t('+ Создать метку') }}</ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuPortal>
        </ContextMenuSub>

        <ContextMenuSub>
          <ContextMenuSubTrigger class="ctx-item">
            <FolderInput class="size-4 opacity-70" />
            <span class="flex-1">{{ t('Переместить') }}</span>
            <ChevronRight class="size-3.5 opacity-60" />
          </ContextMenuSubTrigger>
          <ContextMenuPortal>
            <ContextMenuSubContent
              class="z-[var(--z-popover,70)] min-w-48 overflow-hidden rounded-popover border border-border bg-popover p-1 text-popover-foreground shadow-popover"
            >
              <ContextMenuItem
                v-for="t in moveTargets()"
                :key="t.key"
                class="ctx-item"
                @select="emit('act', 'move', t.key)"
              >
                <component :is="folderMeta(t.key).icon" class="size-4 opacity-70" />
                {{ t.label }}
              </ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuPortal>
        </ContextMenuSub>

        <ContextMenuSeparator class="ctx-sep" />

        <ContextMenuItem class="ctx-item" @select="emit('act', 'archive')">
          <Archive class="size-4 opacity-70" /> {{ t('В архив') }} </ContextMenuItem>
        <ContextMenuItem
          class="ctx-item text-destructive"
          @select="emit('act', 'trash')"
        >
          <Trash2 class="size-4" /> {{ inTrash ? t('Удалить навсегда') : t('В корзину') }}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenuPortal>
  </ContextMenuRoot>
</template>

<style scoped>
.ctx-item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  border-radius: var(--ds-radius-sm);
  padding: 0.375rem 0.5rem;
  font-size: 0.8125rem;
  cursor: default;
  outline: none;
  user-select: none;
}
.ctx-item[data-highlighted] {
  background-color: var(--accent);
  color: var(--accent-foreground);
}
.ctx-item[data-disabled] {
  opacity: 0.5;
  pointer-events: none;
}
.ctx-label {
  padding: 0.375rem 0.5rem;
  font-size: 0.6875rem;
  color: var(--muted-foreground);
}
.ctx-sep {
  height: 1px;
  margin: 0.25rem -0.25rem;
  background-color: var(--border);
}
</style>
