<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
// AI Ask — правая панель поверх любого экрана, как карточка записи.
//
// Была модалка по центру: она перекрывала работу, ради которой и спрашивают
// («что с этой задачей?» — а задачи за окном уже не видно). Панель справа
// оставляет экран на месте, поэтому ассистент открывается рядом с делом,
// а не вместо него — тем же Sheet, что и карточка у разработчиков.
//
// Слева внутри панели — разговоры: переписка с ассистентом такая же рабочая
// история, как переписка в почте, и возвращаться к ней надо одним кликом.
//
// RBAC соблюдается сам собой: запрос идёт с Bearer-токеном текущей сессии, и
// сервер строит Viewer из ТОГО ЖЕ req.auth, что и все остальные маршруты.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, type AiChatListItem } from '../api';
import AiConversation from './AiConversation.vue';
import { chatUpdatedAt } from './chat-time';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { MessageSquarePlus, History, Maximize2, Trash2, X, GlassIcon } from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{
  open: boolean;
  /** Можно ли развернуть разговор в раздел «Ассистент» (раздел открыт пользователю). */
  canExpand?: boolean;
}>();
const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'open-record', id: number): void;
  (e: 'open-wiki', id: number, space: 'wiki' | 'helpdesk'): void;
  /** Развернуть во весь экран: раздел «Ассистент» с тем же разговором. */
  (e: 'expand', chatId: number | null): void;
}>();

const openProxy = computed({
  get: () => props.open,
  set: (v: boolean) => emit('update:open', v),
});

const chatId = ref<number | null>(null);
const conversation = ref<InstanceType<typeof AiConversation> | null>(null);
const panelBodyRef = ref<HTMLElement | null>(null);
const chats = ref<AiChatListItem[]>([]);
/*
 * История спрятана по умолчанию: пришли задать вопрос, а не листать архив.
 * Открывается кнопкой и остаётся открытой, пока панель не закрыли.
 */
const showHistory = ref(false);

async function loadChats(): Promise<void> {
  try {
    chats.value = await api.aiChats();
  } catch {
    // Список разговоров — удобство, а не ответ на вопрос: молча остаёмся
    // с текущей перепиской, которая уже на экране.
  }
}

function startNew(): void {
  chatId.value = null;
  conversation.value?.reset();
  showHistory.value = false;
}

/** Развернуть в раздел: панель закрывается, разговор продолжается там. */
function expand(): void {
  emit('expand', chatId.value);
  openProxy.value = false;
}

function openChat(id: number): void {
  chatId.value = id;
  showHistory.value = false;
}

async function removeChat(chat: AiChatListItem): Promise<void> {
  if (!(await confirmAction(t('Удалить разговор «{v0}»?', { v0: chat.title }), {'effect': t('Разговор и его сообщения будут удалены.'), 'scope': t('Только выбранный разговор. Уже выполненные действия ассистента не отменяются.'), 'undo': t('Восстановления переписки нет.')}))) return;
  try {
    await api.deleteAiChat(chat.id);
    if (chatId.value === chat.id) chatId.value = null;
    await loadChats();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить разговор'));
  }
}

const activeTitle = computed(() => chats.value.find((c) => c.id === chatId.value)?.title ?? t('Новый разговор'));

function hasBlockingOverlay(): boolean {
  // Не перехватываем Escape у подтверждения удаления или открытого интерактивного меню/поповера
  // (исключаем пассивные Tooltip-обёртки, чтобы наведение на кнопку не блокировало Escape).
  if (document.querySelector('[role="alertdialog"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"], [data-slot="popover-content"][data-state="open"]')) return true;
  const dialogs = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
  const ownDialog = panelBodyRef.value?.closest<HTMLElement>('[role="dialog"]') ?? null;
  const topDialog = dialogs[dialogs.length - 1] ?? null;
  return Boolean(topDialog && ownDialog && topDialog !== ownDialog);
}

function onSheetEscape(e: KeyboardEvent): void {
  if (hasBlockingOverlay()) {
    e.preventDefault();
    return;
  }
  openProxy.value = false;
}

function onWindowKeydown(e: KeyboardEvent): void {
  if (!props.open || e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
  if (hasBlockingOverlay()) return;
  e.preventDefault();
  openProxy.value = false;
}

onMounted(() => window.addEventListener('keydown', onWindowKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onWindowKeydown));

watch(() => props.open, (isOpen) => { if (isOpen) void loadChats(); });
</script>

<template>
  <Sheet v-model:open="openProxy">
    <SheetContent
      side="right"
      class="flex w-full flex-col gap-0 p-0 sm:max-w-[min(42rem,94vw)]"
      overlay-class="bg-transparent backdrop-blur-0"
      :description="t('ИИ-ассистент: поиск и действия по вашим данным')"
      :show-close="false"
      @escape-key-down="onSheetEscape"
    >
      <SheetTitle class="sr-only">{{ t('Ассистент') }}</SheetTitle>

      <header class="flex items-center gap-2.5 border-b border-border px-4 py-3">
        <GlassIcon name="ai" :size="32" />
        <div class="min-w-0 flex-1">
          <h2 class="truncate text-sm font-semibold leading-tight">{{ activeTitle }}</h2>
          <p class="truncate text-xs text-muted-foreground"> {{ t('Видит только то, что видите вы. Изменения — после вашего подтверждения') }} </p>
        </div>

        <!-- Вкладки «Ассистент» в шапке больше нет (группы разделов, 22.11.2026):
             длинный разговор разворачивают отсюда, не теряя переписки. -->
        <Button
          v-if="canExpand"
          type="button"
          variant="ghost"
          size="icon-sm"
          class="disabled:pointer-events-auto"
          :disabled="conversation?.sending"
          :title="conversation?.sending ? t('Дождитесь ответа — потом можно развернуть') : t('Открыть во весь экран')"
          :aria-label="t('Открыть во весь экран')"
          @click="expand"
        >
          <Maximize2 class="size-4" />
        </Button>
        <Button type="button" variant="ghost" size="icon-sm" :title="t('Новый разговор')" :aria-label="t('Новый разговор')" @click="startNew">
          <MessageSquarePlus class="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          :selected="showHistory"
          :aria-pressed="showHistory"
          :title="t('История разговоров')"
          :aria-label="t('История разговоров')"
          @click="showHistory = !showHistory"
        >
          <History class="size-4" />
        </Button>
        <Button type="button" variant="ghost" size="icon-sm" :title="t('Закрыть')" :aria-label="t('Закрыть')" @click="openProxy = false">
          <X class="size-4" />
        </Button>
      </header>

      <div ref="panelBodyRef" class="relative flex min-h-0 flex-1">
        <!-- История: слева, как список писем — свежий сверху. -->
        <aside
          v-if="showHistory"
          class="flex w-56 shrink-0 flex-col border-r border-border bg-muted/20 p-2 max-sm:absolute max-sm:inset-0 max-sm:z-10 max-sm:w-full max-sm:bg-surface-modal"
        >
          <p class="px-1 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Разговоры') }} </p>
          <p v-if="!chats.length" class="px-1 py-3 text-xs text-muted-foreground"> {{ t('Пока пусто. Первый вопрос сам заведёт разговор.') }} </p>
          <div class="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
            <div v-for="c in chats" :key="c.id" class="group/chat relative">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                :selected="chatId === c.id"
                :aria-current="chatId === c.id ? 'true' : undefined"
                class="block h-auto w-full whitespace-normal rounded-md py-1.5 pl-2 pr-7 text-left text-xs focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
                :class="chatId === c.id ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
                @click="openChat(c.id)"
              >
                <span class="block truncate">{{ c.title }}</span>
                <span class="mt-0.5 block text-xs text-muted-foreground">{{ chatUpdatedAt(c.updatedAt) }}</span>
                <span v-if="c.hasReply === false" class="mt-0.5 block text-xs text-status-warning-fg">{{ t('Ответ не получен') }}</span>
              </Button>
              <Button
                type="button"
                variant="destructive-soft"
                size="icon-xs"
                class="absolute right-1 top-1/2 size-6 -translate-y-1/2 rounded opacity-0 transition-opacity focus-visible:opacity-100 group-hover/chat:opacity-100 max-md:opacity-100 motion-safe:active:-translate-y-1/2 [&_svg:not(.v5b-glass-icon)]:size-3"
                :title="t('Удалить разговор')"
                :aria-label="t('Удалить разговор')"
                @click.stop="removeChat(c)"
              >
                <Trash2 class="size-3" />
              </Button>
            </div>
          </div>
        </aside>

        <div class="flex min-h-0 min-w-0 flex-1 flex-col px-4 pb-3">
          <AiConversation
            ref="conversation"
            v-model:chat-id="chatId"
            @changed="loadChats"
            @open-record="(id) => emit('open-record', id)"
            @open-wiki="(id, space) => emit('open-wiki', id, space)"
          />
        </div>
      </div>
    </SheetContent>
  </Sheet>
</template>
