<script setup lang="ts">
// Рабочая область модуля «Почта»: Список переписок | разделитель | (Ветка либо Композер).
// Панель ПАПОК/МЕТОК рендерится в левом сайдбаре App через <MailFolders />. Вся
// оркестрация — в singleton-сторе useMail(); здесь — раскладка рабочей области,
// раздвижной splitter, мост «open-record» наверх в App и окно ветки (двойной клик).
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useStorage } from '@vueuse/core';
import { useMediaQuery } from '../composables/useMediaQuery';
import { useMail } from './use-mail';
import { useMailNavigation } from './use-mail-navigation';
import { useMailSettings } from './use-mail-settings';
import type { MailFolderKey, MailMessageDetail } from '../api';
import MailList from './MailList.vue';
import MailThreadReader from './MailThreadReader.vue';
import MailComposer from './MailComposer.vue';
import MailFullDialog from './MailFullDialog.vue';
import MailRuleApplyDialog from './MailRuleApplyDialog.vue';
import ConvertMailDialog from './ConvertMailDialog.vue';
import { Button } from '@/components/ui/button';
import { AlertTriangle, Filter } from '@/components/icons';
import MailboxMirrorView from './MailboxMirrorView.vue';
import { useMailboxMirrors } from './mailbox-mirrors';
import { useNextSteps } from './use-next-steps';
import MailPeopleView from './MailPeopleView.vue';
import { t as tr } from '@/i18n';

const { activeId: mirrorId, allowed: mirrorAllowed, close: closeMirror } = useMailboxMirrors();

// Наверх (App): открыть карточку CRM-контакта / созданную конвертацией запись.
const emit = defineEmits<{ (e: 'open-record', id: number): void }>();

/** Подпись активной полки для заголовка списка (пусто — полка не выбрана). */
const SHELF_LABELS: Record<string, string> = {
  clients: tr('Клиенты'),
  social: tr('Соцсети'),
  newsletter: tr('Рассылки'),
  service: tr('Уведомления'),
  personal: tr('Переписка'),
};

const mail = useMail();
const {
  activeFolderLabel,
  activeCategory,
  searchQuery,
  activeFilter,
  clearFilter,
  visibleThreads,
  listLoading,
  checkLoading,
  listError,
  sortBy,
  filters,
  activeFilterCount,
  labels,
  activeLabelName,
  activeFolder,
  threadMessages,
  readerLoading,
  rightPane,
  activeThreadId,
  convertOpen,
  convertTarget,
  actionMessage,
  // выбор
  selectionCount,
  hasSelection,
  allVisibleSelected,
  bulkBusy,
} = mail;

// Вид «Люди» (GitLab #176): вся переписка с человеком одной лентой вместо списка тем.
const peopleMode = ref(false);
async function openFromPeople(messageId: number): Promise<void> {
  peopleMode.value = false;
  await mail.openMessageById(messageId);
}

// Отметка «ждёт» у переписок, по которым записан открытый «следующий шаг» (GitLab #177).
const listMessageIds = computed<number[]>(() => visibleThreads.value.flatMap((t) => t.messageIds));
const { steps: nextSteps, reload: reloadNextSteps } = useNextSteps(listMessageIds);


// Подпись «на какой ящик пришло» нужна только в сводном режиме («Все ящики»)
// и только когда ящиков реально несколько.
const showMailboxBadge = computed<boolean>(
  () => mail.activeAccountId.value === null && mail.mailAccounts.value.length > 1
);

// Название выбранного ящика — им объясняем, почему в папке меньше писем.
const scopeLabel = computed<string>(() => {
  const id = mail.activeAccountId.value;
  if (id === 'unassigned') return tr('«Без ящика»');
  if (id == null) return '';
  return mail.mailAccounts.value.find((a) => a.id === id)?.email ?? '';
});

// ── применение настройки «область чтения» (readingPane) ──
// 'right'  → список | чтение (как сейчас, splitter)
// 'bottom' → список сверху, чтение снизу
// 'off'    → только список; письмо открывается в полноэкранном окне MailFullDialog
const settingsStore = useMailSettings();
// На телефоне список и одно письмо занимают экран по очереди. Настройку рабочего стола не меняем.
const compactMail = useMediaQuery('(max-width: 767px)');
const readingPane = computed(() => compactMail.value ? 'off' : settingsStore.settings.value.readingPane);
const composing = computed<boolean>(() => rightPane.value.kind === 'compose');

// ── раздвижной splitter: ширина списка переписок (px), localStorage ──
const LIST_WIDTH_MIN = 280;
const LIST_WIDTH_MAX = 640;
const LIST_WIDTH_DEFAULT = 420;

const listWidth = useStorage<number>('mail.listWidth', LIST_WIDTH_DEFAULT);
const dragging = ref(false);

function clampWidth(px: number): number {
  return Math.min(LIST_WIDTH_MAX, Math.max(LIST_WIDTH_MIN, Math.round(px)));
}

let panesLeft = 0;

function onPointerMove(e: PointerEvent): void {
  if (!dragging.value) return;
  listWidth.value = clampWidth(e.clientX - panesLeft);
}

function stopDrag(): void {
  if (!dragging.value) return;
  dragging.value = false;
  document.body.style.userSelect = '';
  document.body.style.cursor = '';
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', stopDrag);
}

function startDrag(e: PointerEvent): void {
  const panes = (e.currentTarget as HTMLElement).parentElement;
  panesLeft = panes ? panes.getBoundingClientRect().left : 0;
  dragging.value = true;
  document.body.style.userSelect = 'none';
  document.body.style.cursor = 'col-resize';
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', stopDrag);
}

// ── окно ветки (двойной клик по строке списка, либо одиночный при readingPane=off) ──
const { fullOpen, openFull } = useMailNavigation(mail, () => {
  peopleMode.value = false;
  closeMirror();
}, () => readingPane.value === 'off');

// ── клавиатура в списке писем ──
// ↑/↓ — двигают выделение (а не скроллят страницу); e — в архив; # / Delete — в корзину.
// После e / # / Delete выделение переходит к следующему письму (быстрая разборка почты).
function scrollRowIntoView(threadId: string): void {
  requestAnimationFrame(() => {
    document.querySelector(`[data-thread-id="${CSS.escape(threadId)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  });
}

function onListKeydown(e: KeyboardEvent): void {
  if (peopleMode.value || (mirrorAllowed.value && mirrorId.value !== null)) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const isMove = e.key === 'ArrowDown' || e.key === 'ArrowUp';
  const isArchive = !e.shiftKey && (e.code === 'KeyE' || e.key === 'e' || e.key === 'E' || e.key === 'у' || e.key === 'У');
  const isDelete = e.key === '#' || (e.shiftKey && e.code === 'Digit3') || e.key === 'Delete';
  if (!isMove && !isArchive && !isDelete) return;
  // Не перехватываем, когда пользователь печатает или открыт композер/диалог/меню.
  const t = e.target as HTMLElement | null;
  if (t instanceof HTMLElement && (
    t.closest('[role="dialog"], [role="alertdialog"], [role="menu"]') ||
    t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable
  )) return;
  if (composing.value || fullOpen.value || convertOpen.value) return;
  const list = visibleThreads.value;
  if (!list.length) return;
  const idx = list.findIndex((x) => x.threadId === activeThreadId.value);

  if (isMove) {
    e.preventDefault();
    const nextIdx = e.key === 'ArrowDown'
      ? (idx < 0 ? 0 : Math.min(idx + 1, list.length - 1))
      : (idx < 0 ? 0 : Math.max(idx - 1, 0));
    const target = list[nextIdx];
    if (!target || target.threadId === activeThreadId.value) return;
    void mail.openThread(target.threadId);
    scrollRowIntoView(target.threadId);
    return;
  }

  // e — архив, # / Delete — корзина (в корзине — с подтверждением), затем выделяем соседнее.
  if (idx < 0) return;
  e.preventDefault();
  const action = isArchive ? mail.onArchiveThread : mail.onDeleteThread;
  // Соседа выбирает хранилище, пока пользователь сам не открыл другую ветку.
  void action('keyboard').then(() => {
    if (activeThreadId.value && !fullOpen.value) scrollRowIntoView(activeThreadId.value);
  });
}
onMounted(() => window.addEventListener('keydown', onListKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onListKeydown));

// Одиночный клик по строке: при выключенной области чтения открываем полноэкранное
// окно (нет панели чтения), иначе — обычное открытие в правой/нижней панели.
async function openFromList(threadId: string): Promise<void> {
  if (readingPane.value === 'off') {
    // Для черновиков сохраняем поведение: открыть в композере.
    if (activeFolder.value === 'drafts') {
      await mail.onOpenFromList(threadId);
      return;
    }
    await openFull(threadId);
    return;
  }
  await mail.onOpenFromList(threadId);
}

// При переключении области чтения в 'off' закрываем встроенную панель чтения.
watch(readingPane, (pane) => {
  if (pane === 'off' && activeThreadId.value && !fullOpen.value && rightPane.value.kind === 'reader') {
    mail.closeReader();
  }
});

// Действия композера из окна закрывают окно, чтобы показать результат в раскладке.
function fullCompose(mode: 'reply' | 'replyAll' | 'forward', base: MailMessageDetail): void {
  fullOpen.value = false;
  mail.startCompose(mode, base);
}
function fullArchive(): void {
  fullOpen.value = false;
  void mail.onArchiveThread();
}
function fullDelete(): void {
  fullOpen.value = false;
  void mail.onDeleteThread();
}
function fullMoveThread(folder: MailFolderKey): void {
  fullOpen.value = false;
  void mail.moveThread(folder);
}
function fullConvert(target: 'task' | 'lead' | 'deal' | 'contract' | 'ticket'): void {
  // Диалог конвертации появится поверх окна — окно оставляем открытым.
  mail.startConvert(target);
}
function fullOpenContact(id: number): void {
  fullOpen.value = false;
  mail.onOpenContact(id);
}

onMounted(() => {
  mail.setOpenRecordHandler((id: number) => emit('open-record', id));
  void mail.init();
});

// Сколько непрочитанных в текущей папке: если 0 (например, пустые «Черновики»),
// кнопку «прочитать все» не показываем.
const activeFolderUnread = computed<number>(() => {
  const folderEntry = mail.folders.value.find((f) => f.key === activeFolder.value);
  if (folderEntry) return folderEntry.unread;
  return visibleThreads.value.reduce((sum, t) => sum + t.unread, 0);
});

function onResetListFilters(): void {
  mail.resetFilters();
  if (mail.activeLabel.value !== null) mail.selectLabel(null);
}

// Сервер отдаёт переписки страницами по сотне. Пока за загруженными есть ещё,
// называть их полным числом найденного нельзя.
const foundLabel = computed<string>(() =>
  mail.hasMore.value
    ? tr('{v0}+ (остальные — «Показать ещё» внизу списка)', { v0: visibleThreads.value.length })
    : String(visibleThreads.value.length),
);

onBeforeUnmount(() => {
  stopDrag();
  // Ушли из почты — «Исходящие» перечитывать незачем.
  mail.stopOutboxWatch();
});
</script>

<template>
  <MailboxMirrorView v-if="mirrorAllowed && mirrorId !== null" />
  <div v-else class="flex h-full min-h-0 flex-col">
    <div class="mb-2 inline-flex self-start rounded-lg border border-border/75 bg-muted/60 p-0.5 text-xs" role="group" :aria-label="tr('Вид почты')">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        :selected="!peopleMode"
        :aria-pressed="!peopleMode"
        class="h-auto px-3 py-1"
        :class="!peopleMode ? 'font-medium shadow-xs' : 'font-normal text-muted-foreground hover:text-foreground'"
        data-test="mail-view-threads"
        @click="peopleMode = false"
      >{{ tr('Переписки') }}</Button>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        :selected="peopleMode"
        :aria-pressed="peopleMode"
        class="h-auto px-3 py-1"
        :class="peopleMode ? 'font-medium shadow-xs' : 'font-normal text-muted-foreground hover:text-foreground'"
        :title="tr('Вся переписка с человеком одной лентой, независимо от темы')"
        data-test="mail-view-people"
        @click="peopleMode = true"
      >{{ tr('Люди') }}</Button>
    </div>
    <MailPeopleView v-if="peopleMode" class="min-h-0 flex-1" @open-message="openFromPeople" @open-contact="(id) => emit('open-record', id)" />
    <template v-else>
    <!-- Когда включён фильтр, называть строку папкой нельзя: показана выборка,
         а не вся папка — иначе непонятно, почему писем меньше, чем в счётчике. -->
    <p v-if="activeFilter" class="mb-2 flex items-center gap-1.5 px-0.5 text-xs font-medium text-primary">
      <Filter class="size-3.5 shrink-0" />
      <span class="min-w-0 truncate">{{ tr('Фильтр «{name}» · найдено:', { name: activeFilter.name }) }} {{ foundLabel }}</span>
      <Button type="button" variant="ghost" size="xs" class="h-6 shrink-0 px-1.5 py-0.5 text-muted-foreground hover:text-foreground" @click="clearFilter()"> {{ tr('сбросить') }} </Button>
    </p>
    <p v-else class="mb-2 flex items-center gap-2 px-0.5 text-xs font-medium text-muted-foreground">
      <!-- Полка сужает выдачу так же, как папка: без неё в заголовке поиск
           «ничего не нашёл» выглядел ошибкой, хотя письма лежали вне полки. -->
      <span class="min-w-0 truncate">{{ tr('Папка «{name}»', { name: activeFolderLabel }) }}<template v-if="activeCategory">{{ tr(' · полка «{name}»', { name: SHELF_LABELS[activeCategory] ?? activeCategory }) }}</template></span>
      <Button
        v-if="activeCategory"
        type="button"
        variant="ghost"
        size="xs"
        class="h-6 shrink-0 px-1.5 py-0.5 text-text-accent hover:text-text-accent"
        :title="tr('Показать всю папку, без полки')"
        @click="mail.selectCategory(null)"
      >{{ tr('вся папка') }}</Button>
      <!-- «Прочитать все» бьёт по всей папке на сервере: счётчик считает всю
           папку, а список показывает последние 100 — выделением их не достать. -->
      <Button
        v-if="activeFolderUnread > 0"
        type="button"
        variant="ghost"
        size="xs"
        class="h-6 shrink-0 px-1.5 py-0.5 text-muted-foreground hover:text-foreground"
        :title="tr('Пометить прочитанными все письма папки (включая не показанные в списке)')"
        @click="mail.markFolderReadAll()"
      >{{ tr('прочитать все') }}</Button>
    </p>

    <div
      v-if="listError"
      role="alert"
      class="mb-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <AlertTriangle class="mt-0.5 size-4 shrink-0" />
      <span class="flex-1">{{ listError }}</span>
      <Button
        type="button"
        variant="link"
        size="xs"
        class="h-auto shrink-0 px-1 py-0 text-sm font-medium text-[var(--tone-danger-fg)] underline underline-offset-2"
        :disabled="listLoading"
        @click="mail.loadThreads()"
      >{{ tr('Повторить загрузку') }}</Button>
    </div>

    <!-- Две панели делят доступную ширину без горизонтального скролла на 1024–1280px. -->
    <div class="min-h-0 flex-1 overflow-x-hidden">
    <div
      class="flex h-full min-h-0"
      :class="readingPane === 'right' ? 'min-w-0 flex-row' : 'min-w-0 flex-col'"
    >
      <!-- список переписок -->
      <!-- off + composing: список скрыт, композер занимает всю область -->
      <div
        v-show="!(readingPane === 'off' && composing)"
        class="flex min-h-0"
        :class="readingPane === 'right' ? 'min-w-0' : 'min-w-0 flex-1'"
        :style="readingPane === 'right' ? { width: `min(${listWidth}px, 50%)`, flex: '0 0 auto' } : undefined"
      >
        <MailList
          :threads="visibleThreads"
          :next-steps="nextSteps"
          :active-thread-id="activeThreadId"
          :loading="listLoading"
          :checking="checkLoading"
          :error="listError"
          :sort-by="sortBy"
          :filters="filters"
          :active-filter-count="activeFilterCount"
          :labels="labels"
          :active-label-name="activeLabelName"
          :saved-filter-name="activeFilter?.name ?? null"
          :search-query="searchQuery"
          @clear-saved-filter="clearFilter()"
          :is-selected="mail.isThreadSelected"
          :selection-count="selectionCount"
          :has-selection="hasSelection"
          :all-selected="allVisibleSelected"
          :bulk-busy="bulkBusy"
          :current-folder="activeFolder"
          :show-mailbox="showMailboxBadge"
          :hidden-count="mail.hiddenInFolder.value"
          :scope-label="scopeLabel"
          :has-more="mail.hasMore.value"
          :loading-more="mail.loadingMore.value"
          @load-more="mail.loadMore()"
          @open="openFromList"
          @open-full="openFull"
          @star="mail.onStarThread"
          @search="mail.onSearch"
          @refresh="mail.checkMail"
          @sort="mail.setSortBy"
          @toggle-filter="mail.toggleFilter"
          @reset-filters="onResetListFilters"
          @toggle-select="mail.toggleThreadSelected"
          @toggle-select-all="mail.toggleSelectAll"
          @clear-selection="mail.clearSelection"
          @bulk-action="(a, f) => mail.bulkAction(a, f)"
          @bulk-label="(p) => mail.bulkAssignLabel(p.labelId, p.on)"
          @bulk-shelve="(c) => mail.bulkSetShelf(c)"
          @row-action="(p) => mail.rowAction(p.thread, p.action, p.folder)"
          @row-shelve="(p) => mail.rowShelve(p.thread, p.category)"
          @row-rule="(p) => mail.shelveSender(p.email, p.category as 'social' | 'newsletter' | 'service' | 'personal')"
          @row-label-rule="(p) => mail.labelSender(p.email, p.labelId)"
          @row-label-one="(p) => mail.rowAssignLabel(p.thread, p.labelId)"
          @show-all-accounts="mail.selectAccount(null)"
        />
      </div>

      <!-- разделитель: только для области чтения справа -->
      <div
        v-if="readingPane === 'right'"
        class="panel-resize-handle relative flex w-3 shrink-0 cursor-col-resize touch-none items-stretch justify-center"
        :data-dragging="dragging"
        role="separator"
        aria-orientation="vertical"
        :title="tr('Перетащите, чтобы изменить ширину')"
        @pointerdown.prevent="startDrag"
        @dblclick="listWidth = LIST_WIDTH_DEFAULT"
      >
      </div>

      <!-- тонкий горизонтальный разделитель для области чтения снизу -->
      <div v-else-if="readingPane === 'bottom'" class="my-1.5 h-px shrink-0 bg-border"></div>

      <!-- панель чтения/композера: справа или снизу; при 'off' — скрыта,
           но композер при 'off' всё равно показываем (письмо пишем во весь экран) -->
      <div
        v-if="readingPane !== 'off' || composing"
        class="flex min-h-0 min-w-0 flex-1"
      >
        <MailComposer
          v-if="rightPane.kind === 'compose'"
          :key="`${rightPane.mode}-${rightPane.base?.id ?? 'new'}`"
          :mode="rightPane.mode"
          :base="rightPane.base"
          @sent="mail.onComposerSent"
          @cancel="mail.onComposerCancel"
        />
        <MailThreadReader
          v-else
          :messages="threadMessages"
          @step-created="reloadNextSteps"
          :loading="readerLoading"
          :labels="labels"
          :folder="activeFolder"
          @reply-message="(m) => mail.startCompose('reply', m)"
          @reply-all-message="(m) => mail.startCompose('replyAll', m)"
          @forward-message="(m) => mail.startCompose('forward', m)"
          @toggle-star-message="(p) => mail.onToggleStarMessage(p.id, p.starred)"
          @toggle-read-message="(p) => mail.onToggleReadMessage(p.id, p.unread)"
          @move-message="(p) => mail.moveMessage(p.id, p.folder)"
          @label-message="(p) => mail.assignMessageLabel(p.id, p.labelId, p.on, p.current)"
          @archive-thread="mail.onArchiveThread"
          @delete-thread="mail.onDeleteThread"
          @move-thread="(f) => mail.moveThread(f)"
          @convert="(t) => mail.startConvert(t)"
          @open-contact="mail.onOpenContact"
          @close="mail.closeReader"
        />
      </div>
    </div>

    <!-- окно ветки: двойной клик по строке списка -->
    <MailFullDialog
      v-model:open="fullOpen"
      :messages="threadMessages"
      :loading="readerLoading"
      :labels="labels"
      :folder="activeFolder"
      @reply-message="(m) => fullCompose('reply', m)"
      @reply-all-message="(m) => fullCompose('replyAll', m)"
      @forward-message="(m) => fullCompose('forward', m)"
      @toggle-star-message="(p) => mail.onToggleStarMessage(p.id, p.starred)"
      @toggle-read-message="(p) => mail.onToggleReadMessage(p.id, p.unread)"
      @move-message="(p) => mail.moveMessage(p.id, p.folder)"
      @label-message="(p) => mail.assignMessageLabel(p.id, p.labelId, p.on, p.current)"
      @archive-thread="fullArchive"
      @delete-thread="fullDelete"
      @move-thread="fullMoveThread"
      @convert="fullConvert"
      @open-contact="fullOpenContact"
      @step-created="reloadNextSteps"
    />
  </div>
  </template>
  </div>

  <!-- Всегда смонтированы: сохранение правила из настроек и конвертация работают
       даже в режиме «Люди» или просмотра чужого ящика. -->
  <MailRuleApplyDialog />

  <!-- Диалог: письмо → задача/сделка/договор -->
  <ConvertMailDialog
    v-model:open="convertOpen"
    :target="convertTarget"
    :message="actionMessage"
    @created="mail.onConverted"
  />
</template>
