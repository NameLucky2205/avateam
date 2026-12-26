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

/** Зависимости слайса: видимые треды + перезагрузка данных стора. */
export interface SelectionDeps {
  threads: ComputedRef<MailThread[]>;
  activeFolder?: Ref<MailFolderKey>;
  reloadList: () => Promise<void>;
  reloadFolders: () => Promise<void>;
  reloadLabels: () => Promise<void>;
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

  /** Сообщение-результат для тоста по виду массового действия. */
  function actionToast(action: MailBatchAction, count: number, folder?: MailFolderKey, permanent = false): string {
    const n = `${count} ${pluralThreads(count)}`;
    switch (action) {
      case 'read': return `Отмечено прочитанным: ${n}`;
      case 'unread': return `Отмечено непрочитанным: ${n}`;
      case 'star': return `В избранном: ${n}`;
      case 'unstar': return `Снята отметка: ${n}`;
      case 'archive': return `В архиве: ${n}`;
      case 'trash': return permanent ? `Удалено навсегда: ${n}` : `В корзине: ${n}`;
      case 'move': return folder ? `Перемещено в «${folderMeta(folder).label}»: ${n}` : `Перемещено: ${n}`;
      default: return 'Готово';
    }
  }

  async function confirmPermanentDelete(count: number): Promise<boolean> {
    const n = `${count} ${pluralThreads(count)}`;
    return confirmAction(`Удалить навсегда ${n}?`, {
      effect: 'Выбранные письма будут безвозвратно удалены из Корзины.',
      scope: `Только выбранные переписки (${n}).`,
      undo: 'Восстановления в Team ERP нет; сохраните нужные письма заранее.',
    }, { confirmLabel: 'Удалить навсегда', destructive: true });
  }

  async function bulkAction(action: MailBatchAction, folder?: MailFolderKey): Promise<void> {
    const ids = collectMessageIds(deps.threads.value, selectedThreadIds.value);
    const count = selectedThreadIds.value.size;
    if (ids.length === 0) return;
    const permanent = action === 'trash' && deps.activeFolder?.value === 'trash';
    if (permanent && !(await confirmPermanentDelete(count))) return;
    bulkBusy.value = true;
    try {
      await api.mail.batch(ids, action, folder);
      toast.success(actionToast(action, count, folder, permanent));
      clearSelection();
      await Promise.all([deps.reloadList(), deps.reloadFolders()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось выполнить действие');
    } finally {
      bulkBusy.value = false;
    }
  }

  async function bulkAssignLabel(labelId: number, on: boolean): Promise<void> {
    const ids = collectMessageIds(deps.threads.value, selectedThreadIds.value);
    if (ids.length === 0) return;
    bulkBusy.value = true;
    try {
      await Promise.all(ids.map((id) => api.mail.assignLabel(id, labelId, on)));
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
      toast.success(on ? 'Метка назначена' : 'Метка снята');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось изменить метку');
    } finally {
      bulkBusy.value = false;
    }
  }

  async function bulkSetShelf(category: string | null): Promise<void> {
    const ids = collectMessageIds(deps.threads.value, selectedThreadIds.value);
    if (ids.length === 0) return;
    bulkBusy.value = true;
    try {
      const { moved } = await api.mail.setCategory(ids, category);
      toast.success(category === null
        ? `Полка определяется автоматически: ${moved}`
        : `Перенесено на полку: ${moved}`);
      clearSelection();
      await Promise.all([deps.reloadList(), deps.reloadFolders()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось перенести на полку');
    } finally {
      bulkBusy.value = false;
    }
  }

  // Меню правой кнопки работает по той ветке, на которой его вызвали, и не
  // меняет выделение: так же ведут себя почтовые клиенты, и человек не теряет
  // набранный галочками список из-за случайного щелчка.
  async function rowAction(
    thread: MailThread, action: MailBatchAction, folder?: MailFolderKey
  ): Promise<void> {
    if (thread.messageIds.length === 0) return;
    const permanent = action === 'trash' && (deps.activeFolder?.value === 'trash' || thread.folder === 'trash');
    if (permanent && !(await confirmPermanentDelete(1))) return;
    bulkBusy.value = true;
    try {
      await api.mail.batch([...thread.messageIds], action, folder);
      toast.success(actionToast(action, 1, folder, permanent));
      await Promise.all([deps.reloadList(), deps.reloadFolders()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось выполнить действие');
    } finally {
      bulkBusy.value = false;
    }
  }

  async function rowShelve(thread: MailThread, category: string | null): Promise<void> {
    if (thread.messageIds.length === 0) return;
    bulkBusy.value = true;
    try {
      const { moved } = await api.mail.setCategory([...thread.messageIds], category);
      toast.success(category === null
        ? `Полка определяется автоматически: ${moved}`
        : `Перенесено на полку: ${moved}`);
      await Promise.all([deps.reloadList(), deps.reloadFolders()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось перенести на полку');
    } finally {
      bulkBusy.value = false;
    }
  }

  async function rowAssignLabel(thread: MailThread, labelId: number): Promise<void> {
    if (thread.messageIds.length === 0) return;
    bulkBusy.value = true;
    try {
      await Promise.all(thread.messageIds.map((id) => api.mail.assignLabel(id, labelId, true)));
      toast.success('Метка назначена');
      await deps.reloadList();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Не удалось назначить метку');
    } finally {
      bulkBusy.value = false;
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
    bulkAction,
    bulkAssignLabel,
    bulkSetShelf,
    rowAction,
    rowShelve,
    rowAssignLabel,
  };
}

/** Русское склонение «переписка/переписки/переписок». */
function pluralThreads(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'переписка';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return 'переписки';
  return 'переписок';
}
