<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { openPromptDialog } from '@/lib/confirm-dialog';
// Раздел «Ассистент»: слева разговоры, справа переписка.
//
// Быстрая панель хороша для одного вопроса на бегу, но работа с ассистентом —
// это не один вопрос: нашли задачу, уточнили исполнителя, попросили завести
// подзадачу. Такой разговор нужно уметь отложить и вернуться к нему завтра,
// поэтому переписка живёт на сервере и она личная — чужие разговоры не видны
// никому, включая владельца аккаунта.
import { onMounted, ref } from 'vue';
import { api, type AiChatListItem } from '../api';
import AiConversation from './AiConversation.vue';
import { chatUpdatedAt } from './chat-time';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { Loader2, MessageSquarePlus, Trash2, Pencil, GlassIcon } from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{
  /** Разговор, развёрнутый из панели ✦ (AiAskPanel): открыть сразу его. */
  initialChatId?: number | null;
}>();
const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'open-wiki', id: number, space: 'wiki' | 'helpdesk'): void;
}>();

const chats = ref<AiChatListItem[]>([]);
const activeId = ref<number | null>(props.initialChatId ?? null);
const conversation = ref<InstanceType<typeof AiConversation> | null>(null);
const loading = ref(true);

async function loadChats(): Promise<void> {
  try {
    chats.value = await api.aiChats();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось загрузить разговоры'));
  } finally {
    loading.value = false;
  }
}

/** Новый разговор — это просто чистый лист: он заведётся с первым вопросом. */
function startNew(): void {
  activeId.value = null;
  conversation.value?.reset();
}

async function removeChat(chat: AiChatListItem): Promise<void> {
  if (!(await confirmAction(t('Удалить разговор «{v0}»?', { v0: chat.title }), {'effect': t('Разговор и его сообщения будут удалены.'), 'scope': t('Только выбранный разговор. Уже выполненные действия ассистента не отменяются.'), 'undo': t('Восстановления переписки нет.')}))) return;
  try {
    await api.deleteAiChat(chat.id);
    if (activeId.value === chat.id) activeId.value = null;
    await loadChats();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить разговор'));
  }
}

async function renameChat(chat: AiChatListItem): Promise<void> {
  const next = await openPromptDialog({
    title: t('Переименовать разговор'),
    message: t('Новое название разговора:'),
    defaultValue: chat.title,
    required: true,
    confirmLabel: t('Сохранить'),
  });
  if (next == null) return;
  const title = next.trim();
  if (!title || title === chat.title) return;
  try {
    await api.renameAiChat(chat.id, title);
    await loadChats();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось переименовать разговор'));
  }
}

onMounted(loadChats);
</script>

<template>
  <div class="flex h-full min-h-0 gap-3">
    <!-- Список разговоров: как в почте — слева, самый свежий сверху. -->
    <aside class="flex w-64 shrink-0 flex-col rounded-lg border border-border bg-muted/30 p-2">
      <Button type="button" variant="secondary" size="sm" class="mb-2 w-full justify-start gap-2" @click="startNew">
        <MessageSquarePlus class="size-4" /> {{ t('Новый разговор') }} </Button>

      <div v-if="loading" class="flex items-center gap-2 px-2 py-4 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ t('Загружаю…') }} </div>
      <p v-else-if="!chats.length" class="px-2 py-4 text-xs text-muted-foreground"> {{ t('Разговоров пока нет. Задайте первый вопрос — он и станет началом.') }} </p>

      <div class="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
        <div v-for="c in chats" :key="c.id" class="group/chat relative">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            :selected="activeId === c.id"
            :aria-current="activeId === c.id ? 'true' : undefined"
            class="block h-auto w-full whitespace-normal rounded-md py-1.5 pl-2 pr-14 text-left text-sm focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
            :class="activeId === c.id ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
            @click="activeId = c.id"
          >
            <span class="block truncate">{{ c.title }}</span>
            <span class="mt-0.5 block text-xs text-muted-foreground">{{ chatUpdatedAt(c.updatedAt) }}</span>
            <span v-if="c.hasReply === false" class="mt-0.5 block text-xs text-status-warning-fg">{{ t('Ответ не получен') }}</span>
          </Button>
          <div class="absolute right-1 top-1/2 flex -translate-y-1/2 gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/chat:opacity-100 max-md:opacity-100">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="size-6 rounded text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3"
              :title="t('Переименовать')"
              :aria-label="t('Переименовать')"
              @click.stop="renameChat(c)"
            >
              <Pencil class="size-3" />
            </Button>
            <Button
              type="button"
              variant="destructive-soft"
              size="icon-xs"
              class="size-6 rounded [&_svg:not(.v5b-glass-icon)]:size-3"
              :title="t('Удалить разговор')"
              :aria-label="t('Удалить разговор')"
              @click.stop="removeChat(c)"
            >
              <Trash2 class="size-3" />
            </Button>
          </div>
        </div>
      </div>
    </aside>

    <section class="flex min-h-0 min-w-0 flex-1 flex-col rounded-card border border-border bg-card p-3">
      <header class="mb-2 flex items-center gap-2.5 border-b border-border pb-2">
        <GlassIcon name="ai" :size="28" />
        <div class="min-w-0">
          <h2 class="truncate text-sm font-semibold">
            {{ chats.find((c) => c.id === activeId)?.title ?? t('Новый разговор') }}
          </h2>
          <p class="truncate text-xs text-muted-foreground"> {{ t('Ищет и меняет данные под вашими правами; изменения — только после подтверждения') }} </p>
        </div>
      </header>

      <AiConversation
        ref="conversation"
        v-model:chat-id="activeId"
        @changed="loadChats"
        @open-record="(id) => emit('open-record', id)"
        @open-wiki="(id, space) => emit('open-wiki', id, space)"
      />
    </section>
  </div>
</template>
