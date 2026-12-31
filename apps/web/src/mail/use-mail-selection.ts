// Слайс множественного выбора и массовых действий модуля «Почта».
// Выделяется из use-mail ради когезии и компактности файлов. Оперирует
// общими refs стора через переданные колбэки (reload*). Состояние выбора —
// Set<threadId>; массовые действия собирают messageIds выбранных тредов и
// шлют их одним вызовом api.mail.batch. Без any, иммутабельные обновления Set.
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import {
  api, type MailBatchAction, type MailFolderKey, type MailThread,
} from '../api';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import { collectMessageIds } from './mail-labels';
import { folderMeta } from './mail-types';
import { t as tr, tp } from '@/i18n';

/** Зависимости слайса: видимые треды + перезагрузка данных стора. */
export interface SelectionDeps {
  threads: ComputedRef<MailThread[]>;
  activeFolder?: Ref<MailFolderKey>;
  reloadList: () => Promise<void>;
  reloadFolders: () => Promise<void>;
  reloadLabels: () => Promise<void>;
  /** Ключ сессии: не применять результаты массовых действий после выхода или смены пользователя (#503). */
  sessionKey?: () => number;
}

/** Публичный интерфейс слайса выбора (часть MailStore). */
export interface SelectionSlice {
  readonly selectedThreadIds: Ref<ReadonlySet<string>>;
  readonly selectionCount: ComputedRef<number>;
  readonly hasSelection: ComputedRef<boolean>;
  readonly allVisibleSelected: ComputedRef<boolean>;
  readonly bulkBusy: Ref<boolean>;
  isThreadSelected: (threadId: string) => boolean;
  toggleThreadSelected: (threadId: string) => void;
  toggleSelectAll: () => void;
  clearSelection: () => void;
  resetSelection: () => void;
  /** Массовое действие над выбранными тредами (read/unread/star/.../move). */
  bulkAction: (action: MailBatchAction, folder?: MailFolderKey) => Promise<void>;
  /** Массовое назначение/снятие метки выбранным письмам. */
  bulkAssignLabel: (labelId: number, on: boolean) => Promise<void>;
  /** Разовый перенос выбранных писем на полку (null — вернуть автоматике). */
  bulkSetShelf: (category: string | null) => Promise<void>;
  /** Действие над одной веткой из меню правой кнопки — выбор не трогает. */
  rowAction: (thread: MailThread, action: MailBatchAction, folder?: MailFolderKey) => Promise<void>;
  /** Перенос всей ветки на полку разово. */
  rowShelve: (thread: MailThread, category: string | null) => Promise<void>;
  rowAssignLabel: (thread: MailThread, labelId: number) => Promise<void>;
}

export function createSelectionSlice(deps: SelectionDeps): SelectionSlice {
  const selectedThreadIds = ref<ReadonlySet<string>>(new Set());
  const bulkBusy = ref(false);

  const selectionCount = computed<number>(() => selectedThreadIds.value.size);
  const hasSelection = computed<boolean>(() => selectedThreadIds.value.size > 0);

  const allVisibleSelected = computed<boolean>(() => {
    const list = deps.threads.value;
    if (list.length === 0) return false;
    return list.every((t) => selectedThreadIds.value.has(t.threadId));
  });

  function isThreadSelected(threadId: string): boolean {
    return selectedThreadIds.value.has(threadId);
  }

  function toggleThreadSelected(threadId: string): void {
    const next = new Set(selectedThreadIds.value);
    if (next.has(threadId)) next.delete(threadId);
    else next.add(threadId);
    selectedThreadIds.value = next;
  }

  function toggleSelectAll(): void {
    if (allVisibleSelected.value) {
      selectedThreadIds.value = new Set();
      return;
    }
    selectedThreadIds.value = new Set(deps.threads.value.map((t) => t.threadId));
  }

  function clearSelection(): void {
    if (selectedThreadIds.value.size > 0) selectedThreadIds.value = new Set();
  }

  function resetSelection(): void {
    clearSelection();
    bulkBusy.value = false;
  }

  /** Сообщение-результат для тоста по виду массового действия. */
  function actionToast(action: MailBatchAction, count: number, folder?: MailFolderKey, permanent = false): string {
    const n = `${count} ${pluralThreads(count)}`;
    switch (action) {
      case 'read': return tr('Отмечено прочитанным: {v0}', { v0: n });
      case 'unread': return tr('Отмечено непрочитанным: {v0}', { v0: n });
      case 'star': return tr('В избранном: {v0}', { v0: n });
      case 'unstar': return tr('Снята отметка: {v0}', { v0: n });
      case 'archive': return tr('В архиве: {v0}', { v0: n });
      case 'trash': return permanent ? tr('Удалено навсегда: {v0}', { v0: n }) : tr('В корзине: {v0}', { v0: n });
      case 'move': return folder ? tr('Перемещено в «{v0}»: {v1}', { v0: folderMeta(folder).label, v1: n }) : tr('Перемещено: {v0}', { v0: n });
      default: return tr('Готово');
    }
  }

  async function confirmPermanentDelete(count: number): Promise<boolean> {
    const n = `${count} ${pluralThreads(count)}`;
    return confirmAction(tr('Удалить навсегда {v0}?', { v0: n }), {
      effect: tr('Выбранные письма будут безвозвратно удалены из Корзины.'),
      scope: tr('Только выбранные переписки ({v0}).', { v0: n }),
      undo: tr('Восстановления в Team ERP нет; сохраните нужные письма заранее.'),
    }, { confirmLabel: tr('Удалить навсегда'), destructive: true });
  }

  async function bulkAction(action: MailBatchAction, folder?: MailFolderKey): Promise<void> {
    const ids = collectMessageIds(deps.threads.value, selectedThreadIds.value);
    const count = selectedThreadIds.value.size;
    if (ids.length === 0) return;
    const session = deps.sessionKey?.();
    const permanent = action === 'trash' && deps.activeFolder?.value === 'trash';
    if (permanent && !(await confirmPermanentDelete(count))) return;
    if (session !== deps.sessionKey?.()) return;
    bulkBusy.value = true;
    try {
      await api.mail.batch(ids, action, folder);
      if (session !== deps.sessionKey?.()) return;
      toast.success(actionToast(action, count, folder, permanent));
      clearSelection();
      await Promise.all([deps.reloadList(), deps.reloadFolders()]);
    } catch (e) {
      if (session !== deps.sessionKey?.()) return;
      toast.error(e instanceof Error ? e.message : tr('Не удалось выполнить действие'));
    } finally {
      if (session === deps.sessionKey?.()) bulkBusy.value = false;
    }
  }

  async function bulkAssignLabel(labelId: number, on: boolean): Promise<void> {
    const ids = collectMessageIds(deps.threads.value, selectedThreadIds.value);
    if (ids.length === 0) return;
    const session = deps.sessionKey?.();
    bulkBusy.value = true;
    try {
      await Promise.all(ids.map((id) => api.mail.assignLabel(id, labelId, on)));
      if (session !== deps.sessionKey?.()) return;
      /*
       * Метку сняли — выбор остаётся, список перечитывается СНАЧАЛА.
       *
       * Прежде выбор сбрасывался до перезагрузки: панель исчезала, человек
       * выделял те же письма заново и жал ту же метку — а список ещё не
       * успел обновиться, галочки в меню не было, и «снять» превращалось в
       * «назначить ещё раз». Метка не уносит письмо из папки, поэтому и
       * сбрасывать выбор незачем: галочка появляется прямо под курсором, и
       * следующий щелчок снимает метку.
       */
      await Promise.all([deps.reloadList(), deps.reloadFolders(), deps.reloadLabels()]);
      if (session !== deps.sessionKey?.()) return;
      toast.success(on ? tr('Метка назначена') : tr('Метка снята'));
    } catch (e) {
      if (session !== deps.sessionKey?.()) return;
      toast.error(e instanceof Error ? e.message : tr('Не удалось изменить метку'));
    } finally {
      if (session === deps.sessionKey?.()) bulkBusy.value = false;
    }
  }

  async function bulkSetShelf(category: string | null): Promise<void> {
    const ids = collectMessageIds(deps.threads.value, selectedThreadIds.value);
    if (ids.length === 0) return;
    const session = deps.sessionKey?.();
    bulkBusy.value = true;
    try {
      const { moved } = await api.mail.setCategory(ids, category);
      if (session !== deps.sessionKey?.()) return;
      toast.success(category === null
        ? tr('Полка определяется автоматически: {v0}', { v0: moved })
        : tr('Перенесено на полку: {v0}', { v0: moved }));
      clearSelection();
      await Promise.all([deps.reloadList(), deps.reloadFolders()]);
    } catch (e) {
      if (session !== deps.sessionKey?.()) return;
      toast.error(e instanceof Error ? e.message : tr('Не удалось перенести на полку'));
    } finally {
      if (session === deps.sessionKey?.()) bulkBusy.value = false;
    }
  }

  // Меню правой кнопки работает по той ветке, на которой его вызвали, и не
  // меняет выделение: так же ведут себя почтовые клиенты, и человек не теряет
  // набранный галочками список из-за случайного щелчка.
  async function rowAction(
    thread: MailThread, action: MailBatchAction, folder?: MailFolderKey
  ): Promise<void> {
    if (thread.messageIds.length === 0) return;
    const session = deps.sessionKey?.();
    const permanent = action === 'trash' && (deps.activeFolder?.value === 'trash' || thread.folder === 'trash');
    if (permanent && !(await confirmPermanentDelete(1))) return;
    if (session !== deps.sessionKey?.()) return;
    bulkBusy.value = true;
    try {
      await api.mail.batch([...thread.messageIds], action, folder);
      if (session !== deps.sessionKey?.()) return;
      toast.success(actionToast(action, 1, folder, permanent));
      await Promise.all([deps.reloadList(), deps.reloadFolders()]);
    } catch (e) {
      if (session !== deps.sessionKey?.()) return;
      toast.error(e instanceof Error ? e.message : tr('Не удалось выполнить действие'));
    } finally {
      if (session === deps.sessionKey?.()) bulkBusy.value = false;
    }
  }

  async function rowShelve(thread: MailThread, category: string | null): Promise<void> {
    if (thread.messageIds.length === 0) return;
    const session = deps.sessionKey?.();
    bulkBusy.value = true;
    try {
      const { moved } = await api.mail.setCategory([...thread.messageIds], category);
      if (session !== deps.sessionKey?.()) return;
      toast.success(category === null
        ? tr('Полка определяется автоматически: {v0}', { v0: moved })
        : tr('Перенесено на полку: {v0}', { v0: moved }));
      await Promise.all([deps.reloadList(), deps.reloadFolders()]);
    } catch (e) {
      if (session !== deps.sessionKey?.()) return;
      toast.error(e instanceof Error ? e.message : tr('Не удалось перенести на полку'));
    } finally {
      if (session === deps.sessionKey?.()) bulkBusy.value = false;
    }
  }

  async function rowAssignLabel(thread: MailThread, labelId: number): Promise<void> {
    if (thread.messageIds.length === 0) return;
    const session = deps.sessionKey?.();
    bulkBusy.value = true;
    try {
      await Promise.all(thread.messageIds.map((id) => api.mail.assignLabel(id, labelId, true)));
      if (session !== deps.sessionKey?.()) return;
      toast.success(tr('Метка назначена'));
      await deps.reloadList();
    } catch (e) {
      if (session !== deps.sessionKey?.()) return;
      toast.error(e instanceof Error ? e.message : tr('Не удалось назначить метку'));
    } finally {
      if (session === deps.sessionKey?.()) bulkBusy.value = false;
    }
  }

  return {
    selectedThreadIds,
    selectionCount,
    hasSelection,
    allVisibleSelected,
    bulkBusy,
    isThreadSelected,
    toggleThreadSelected,
    toggleSelectAll,
    clearSelection,
    resetSelection,
    bulkAction,
    bulkAssignLabel,
    bulkSetShelf,
    rowAction,
    rowShelve,
    rowAssignLabel,
  };
}

/** Склонение «переписка/переписки/переписок» / «thread/threads». */
function pluralThreads(n: number): string {
  return tp(n, ['переписка', 'переписки', 'переписок'], ['thread', 'threads']);
}
