// Слайс чтения ветки и действий над письмами/веткой модуля «Почта».
// Выделяется из use-mail ради когезии и компактности. Оперирует общими refs
// стора через переданные зависимости. Открытие ветки грузит api.mail.thread,
// авто-прочитывает непрочитанные. Действия над письмом/веткой иммутабельно
// патчат состояние и перечитывают список/папки. Без any.
import { type Ref } from 'vue';
import {
  api, type MailFolderKey, type MailMessageDetail, type MailThread,
} from '../api';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import { flatThreadMessageId, folderMeta } from './mail-types';
import { pickAfterRemoval } from './mail-focus';
import { t as tr } from '@/i18n';

/** Зависимости слайса ветки: общие refs стора + хелперы перезагрузки/патча. */
export interface ThreadDeps {
  threads: Ref<MailThread[]>;
  threadMessages: Ref<MailMessageDetail[]>;
  activeThreadId: Ref<string | null>;
  readerLoading: Ref<boolean>;
  activeFolder: Ref<MailFolderKey>;
  selected: () => MailMessageDetail | null;
  loadThreads: () => Promise<void>;
  loadFolders: () => Promise<void>;
  resetReader: () => void;
  cancelMessageLink: () => void;
  openDraft: () => void;
  patchThreadInList: (threadId: string, patch: Partial<MailThread>) => void;
  patchMessageInThread: (messageId: number, patch: Partial<MailMessageDetail>) => void;
  /** Настройка: помечать письмо прочитанным при открытии (из useMailSettings). */
  markReadOnOpen: () => boolean;
  /** Список в том виде, в каком его видит человек (после фильтров и сортировки). */
  visibleThreads: () => MailThread[];
  /**
   * Включена ли область чтения. При выключенной письмо открывается отдельным
   * окном, и самовольно распахнуть его после архивации было бы навязчиво.
   */
  readerVisible: () => boolean;
  /** Не применять ответ чтения после смены авторизованного пользователя. */
  sessionKey?: () => number;
}

/** Публичный интерфейс слайса ветки (часть MailStore). */
export interface ThreadSlice {
  openThread: (threadId: string, wanted?: () => boolean) => Promise<void>;
  onOpenFromList: (threadId: string) => Promise<void>;
  onStarThread: (payload: { threadId: string; starred: boolean }) => Promise<void>;
  onToggleStarMessage: (messageId: number, starred: boolean) => Promise<void>;
  onToggleReadMessage: (messageId: number, unread: boolean) => Promise<void>;
  onArchiveThread: (source?: 'keyboard') => Promise<void>;
  onDeleteThread: (source?: 'keyboard') => Promise<void>;
  moveThread: (folder: MailFolderKey) => Promise<void>;
  moveMessage: (messageId: number, folder: MailFolderKey) => Promise<void>;
}

export function createThreadSlice(deps: ThreadDeps): ThreadSlice {
  // Загрузка писем ветки: в плоском режиме (threadView=off) threadId синтетический
  // («msg:<id>») — грузим одно письмо через api.mail.get; иначе — ветку целиком.
  async function loadBranch(threadId: string): Promise<MailMessageDetail[]> {
    const flatId = flatThreadMessageId(threadId);
    if (flatId != null) {
      const message = await api.mail.get(flatId);
      return [message];
    }
    return api.mail.thread(threadId);
  }

  // ---- открытие ветки (тред целиком) ----
  let loadVersion = 0;
  async function openThread(threadId: string, wanted = () => true): Promise<void> {
    deps.cancelMessageLink();
    const session = deps.sessionKey?.();
    const version = ++loadVersion;
    // Проверяем и номер запроса, и выбор. При A → B → A идентификатор снова
    // тот же, а при закрытии читалки нового запроса вообще нет.
    const latest = () => version === loadVersion && session === deps.sessionKey?.();
    const current = () => latest() && deps.activeThreadId.value === threadId && wanted();
    if (deps.activeThreadId.value !== threadId) deps.threadMessages.value = [];
    deps.activeThreadId.value = threadId;
    deps.readerLoading.value = true;
    try {
      const branch = await loadBranch(threadId);
      if (!current()) return;
      deps.threadMessages.value = branch;
      // Авто-прочтение только если включена настройка markReadOnOpen.
      const unread = deps.markReadOnOpen() ? branch.filter((m) => m.unread) : [];
      if (unread.length > 0) {
        // Отметку ставим только тем, кого сервер правда отметил: раньше ошибка
        // гасилась, а письма всё равно рисовались прочитанными — и после
        // перезагрузки «внезапно» снова оказывались непрочитанными.
        const marked = await Promise.all(unread.map((m) => api.mail.markRead(m.id, true).then(() => m.id, () => null)));
        if (!current()) return;
        const done = new Set(marked.filter((id): id is number => id !== null));
        deps.threadMessages.value = deps.threadMessages.value.map((m) =>
          m.unread && done.has(m.id) ? { ...m, unread: false } : m,
        );
        const left = unread.length - done.size;
        deps.patchThreadInList(threadId, { unread: left });
        if (left > 0) toast.error(tr('Не удалось отметить прочитанными {v0} из {v1} писем — отметка осталась прежней.', { v0: left, v1: unread.length }), { id: `mail-read-${threadId}` });
        await deps.loadFolders();
      }
    } catch (e) {
      if (!current()) return;
      toast.error(e instanceof Error ? e.message : tr('Не удалось открыть переписку'));
      deps.threadMessages.value = [];
      deps.activeThreadId.value = null;
    } finally {
      if (latest()) deps.readerLoading.value = false;
    }
  }

  // Двойной клик по ветке-черновику открывает её в композере, обычный — в ридере.
  async function onOpenFromList(threadId: string): Promise<void> {
    await openThread(threadId);
    if (deps.activeThreadId.value === threadId && !deps.readerLoading.value && deps.activeFolder.value === 'drafts' && deps.selected()) {
      deps.openDraft();
    }
  }

  // ---- звезда из списка тредов ----
  async function onStarThread(payload: { threadId: string; starred: boolean }): Promise<void> {
    const thread = deps.threads.value.find((t) => t.threadId === payload.threadId);
    if (!thread) return;
    deps.patchThreadInList(payload.threadId, { starred: payload.starred });
    try {
      await api.mail.batch([...thread.messageIds], payload.starred ? 'star' : 'unstar');
      await deps.loadFolders();
    } catch (e) {
      deps.patchThreadInList(payload.threadId, { starred: !payload.starred });
      toast.error(e instanceof Error ? e.message : tr('Не удалось изменить отметку'));
    }
  }

  // ---- действия над отдельным письмом ветки ----
  async function onToggleStarMessage(messageId: number, starred: boolean): Promise<void> {
    deps.patchMessageInThread(messageId, { starred });
    try {
      await api.mail.star(messageId, starred);
      if (deps.activeThreadId.value) {
        const anyStar = deps.threadMessages.value.some((m) => m.starred);
        deps.patchThreadInList(deps.activeThreadId.value, { starred: anyStar });
      }
      await deps.loadFolders();
    } catch (e) {
      deps.patchMessageInThread(messageId, { starred: !starred });
      toast.error(e instanceof Error ? e.message : tr('Не удалось изменить отметку'));
    }
  }

  async function onToggleReadMessage(messageId: number, unread: boolean): Promise<void> {
    try {
      await api.mail.markRead(messageId, !unread);
      deps.patchMessageInThread(messageId, { unread });
      if (deps.activeThreadId.value) {
        const cnt = deps.threadMessages.value.filter((m) => m.unread).length;
        deps.patchThreadInList(deps.activeThreadId.value, { unread: cnt });
      }
      await deps.loadFolders();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : tr('Не удалось изменить статус'));
    }
  }

  function captureSelection() {
    const id = deps.activeThreadId.value;
    const version = loadVersion;
    const session = deps.sessionKey?.();
    const folder = deps.activeFolder.value;
    const current = () => version === loadVersion && folder === deps.activeFolder.value && session === deps.sessionKey?.();
    return { id, current };
  }

  /**
   * Перезагрузить список после ухода открытой переписки и выделить письмо,
   * занявшее её место. Иначе читалка гаснет и разбор почты каждый раз
   * приходится продолжать щелчком по списку.
   */
  async function reloadAndAdvance(removed: ReturnType<typeof captureSelection>, source?: 'keyboard'): Promise<void> {
    // За время операции и последующего обновления списка могли открыть другую ссылку.
    const advance = removed.current() && removed.id === deps.activeThreadId.value;
    const before = advance ? deps.visibleThreads() : [];
    if (advance) deps.resetReader();
    await Promise.all([deps.loadThreads(), deps.loadFolders()]);
    if (!advance || !removed.id || !removed.current() || deps.activeThreadId.value !== null) return;
    if (source !== 'keyboard' && !deps.readerVisible()) return;

    const next = pickAfterRemoval(before, removed.id, deps.visibleThreads());
    if (next) await openThread(next);
  }

  // ---- действия над всей открытой веткой ----
  async function batchActiveThread(action: 'archive' | 'trash', label: string, source?: 'keyboard'): Promise<void> {
    const ids = deps.threadMessages.value.map((m) => m.id);
    if (ids.length === 0) return;
    try {
      const removed = captureSelection();
      await api.mail.batch(ids, action, action === 'trash' ? 'trash' : 'archive');
      toast.success(label);
      await reloadAndAdvance(removed, source);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : tr('Не удалось выполнить действие'));
    }
  }

  async function onArchiveThread(source?: 'keyboard'): Promise<void> {
    await batchActiveThread('archive', tr('Переписка в архиве'), source);
  }

  async function onDeleteThread(source?: 'keyboard'): Promise<void> {
    if (deps.activeFolder.value === 'trash') {
      const ids = deps.threadMessages.value.map((m) => m.id);
      if (ids.length === 0) return;
      const ok = await confirmAction(tr('Удалить переписку навсегда?'), {
        effect: tr('Письма этой переписки будут безвозвратно удалены из Корзины.'),
        scope: tr('Только эта переписка (писем: {v0}).', { v0: ids.length }),
        undo: tr('Восстановления в Team ERP нет; сохраните нужные письма заранее.'),
      }, { confirmLabel: tr('Удалить навсегда'), destructive: true });
      if (!ok) return;
      try {
        const removed = captureSelection();
        await Promise.all(ids.map((id) => api.mail.remove(id)));
        toast.success(tr('Переписка удалена навсегда'));
        await reloadAndAdvance(removed, source);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : tr('Не удалось удалить переписку'));
      }
      return;
    }
    await batchActiveThread('trash', tr('Переписка в корзине'), source);
  }

  // ---- перемещение в папку ----
  async function moveThread(folder: MailFolderKey): Promise<void> {
    const ids = deps.threadMessages.value.map((m) => m.id);
    if (ids.length === 0) return;
    try {
      const removed = captureSelection();
      await api.mail.batch(ids, 'move', folder);
      toast.success(tr('Перемещено в «{v0}»', { v0: folderMeta(folder).label }));
      await reloadAndAdvance(removed);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : tr('Не удалось переместить переписку'));
    }
  }

  async function moveMessage(messageId: number, folder: MailFolderKey): Promise<void> {
    try {
      const selection = captureSelection();
      await api.mail.move(messageId, folder);
      toast.success(tr('Письмо перемещено в «{v0}»', { v0: folderMeta(folder).label }));
      if (selection.id && selection.current() && deps.activeThreadId.value === selection.id) await openThread(selection.id);
      await Promise.all([deps.loadThreads(), deps.loadFolders()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : tr('Не удалось переместить письмо'));
    }
  }

  return {
    openThread,
    onOpenFromList,
    onStarThread,
    onToggleStarMessage,
    onToggleReadMessage,
    onArchiveThread,
    onDeleteThread,
    moveThread,
    moveMessage,
  };
}
