// Данные и действия экрана «Бэклог» (GitLab #380). Своего хранилища у экрана нет:
// веха — родитель задачи, порядок — ранг карточки на доске, спринт и оценка —
// те же запросы, что у доски. Пачка — те же запросы по одной задаче.
import { computed, ref, watch, type Ref } from 'vue';
import { api, type ArchivedBacklogItem, type BacklogData, type BacklogItem, type BacklogSprint, type Board } from '../api';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import { openPromptDialog } from '@/lib/confirm-dialog';
import { CLOSE_WITH_CHILDREN_HELP, withOpenChildrenConsent } from '../records/open-children-consent';
import { taskKey } from './board-git';
import { consentHelp, moveWithReopenConsent } from './closed-placement';
import { backlogColumnId } from './intake-rows';
import { moveLocally, pointsText, tasksText } from './backlog-rows';
import { sprintMissing, sprintOfList } from './sprint-view';
import type { SprintForm } from './DevSprintDialog.vue';
import { t } from '@/i18n';

const errorText = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);
export type Place = { afterId: number | null; beforeId: number | null };

export function useBacklog(opts: {
  projectId: Ref<number>;
  boards: Ref<readonly Board[]>;
  onChanged: () => void;
}) {
  const data = ref<BacklogData | null>(null);
  const loading = ref(true);
  const error = ref('');
  const busy = ref(false);
  const archived = ref<ArchivedBacklogItem[] | null>(null);
  const archivedLoading = ref(false);
  const archivedError = ref('');
  const quickInFlight = ref(0);
  let projectEpoch = 0;
  let loadCalls = 0;
  let archivedSeq = 0;
  let quickOpCounter = 0;
  let quickDirty = false;
  const quickSeq = new Map<number, number>();
  /** Последняя подтверждённая сервером оценка по задаче, пока по ней идут быстрые PATCH. */
  const quickBase = new Map<number, number | null>();
  /** Последовательная очередь PATCH по одной задаче, чтобы запросы не приходили не по порядку. */
  const quickChains = new Map<number, Promise<void>>();

  function invalidateQuick(): void {
    quickOpCounter += 1;
    quickSeq.clear();
    quickBase.clear();
  }

  let seq = 0;
  async function load(): Promise<void> {
    const mine = ++seq;
    invalidateQuick();
    loadCalls += 1;
    loading.value = true;
    error.value = '';
    try {
      const next = await api.devBacklog.list(opts.projectId.value);
      if (mine === seq) data.value = next;
    } catch (e) {
      if (mine === seq) error.value = errorText(e, t('Не удалось загрузить бэклог'));
    } finally {
      loadCalls = Math.max(0, loadCalls - 1);
      if (loadCalls === 0) loading.value = false;
    }
  }

  async function loadArchived(): Promise<void> {
    const project = opts.projectId.value;
    const mine = ++archivedSeq;
    archivedLoading.value = true;
    archivedError.value = '';
    try {
      const next = (await api.devBacklog.archived(project)).items;
      if (mine === archivedSeq && project === opts.projectId.value) archived.value = next;
    } catch (e) {
      if (mine === archivedSeq && project === opts.projectId.value) {
        const msg = errorText(e, t('Не удалось загрузить архив'));
        archivedError.value = msg;
        toast.error(msg);
      }
    } finally {
      if (mine === archivedSeq) archivedLoading.value = false;
    }
  }

  watch(opts.projectId, () => {
    projectEpoch += 1;
    archivedSeq += 1;
    data.value = null;
    archived.value = null;
    archivedLoading.value = false;
    archivedError.value = '';
    quickInFlight.value = 0;
    quickDirty = false;
    quickChains.clear();
    invalidateQuick();
    void load();
  }, { immediate: true });

  const keyOf = (id: number): string => taskKey(id, data.value?.taskKey);
  const boardOf = (id: number | null): Board | null => opts.boards.value.find((b) => b.id === id) ?? null;
  const canManageBoard = (id: number | null): boolean => {
    const board = boardOf(id);
    return board != null && board.canManage !== false;
  };
  /** Доски, где задачи ждут своей очереди: не вехи и не спринты прежнего образца. */
  const workBoards = computed(() => opts.boards.value.filter(
    (b) => b.projectId === opts.projectId.value && !b.closedAt && b.kind !== 'milestones' && b.kind !== 'sprint',
  ));

  /**
   * Одно действие над одной или несколькими задачами. Ошибка одной не отменяет
   * остальных; run возвращает false, если человек передумал.
   */
  async function act(
    list: readonly BacklogItem[],
    run: (item: BacklogItem) => Promise<unknown>,
    done: (n: number) => string,
  ): Promise<number> {
    if (busy.value || list.length === 0) return 0;
    invalidateQuick();
    busy.value = true;
    let ok = 0;
    const failed: string[] = [];
    try {
      for (const item of list) {
        try {
          if ((await run(item)) !== false) ok += 1;
        } catch (e) {
          failed.push(list.length === 1 ? errorText(e, t('Не получилось')) : `${keyOf(item.id)}: ${errorText(e, t('ошибка'))}`);
        }
      }
      if (ok > 0) toast.success(done(ok));
      if (failed.length > 0) {
        toast.error(list.length === 1 ? failed[0]! : t('Не вышло с {v0}: {v1}', { v0: failed.length, v1: failed.slice(0, 3).join('; ') }));
      }
      await load();
      if (ok > 0) opts.onChanged();
    } finally {
      busy.value = false;
    }
    return ok;
  }
  const named = (list: readonly BacklogItem[], n: number): string => (list.length === 1 ? keyOf(list[0]!.id) : tasksText(n));

  function setMilestone(list: readonly BacklogItem[], milestoneId: number | null, title: string): Promise<number> {
    return act(list, (i) => api.updateRecord(i.id, { parentId: milestoneId }), (n) => (
      milestoneId == null ? t('{v0}: веха снята', { v0: named(list, n) }) : t('{v0} → веха «{v1}»', { v0: named(list, n), v1: title })));
  }

  /** В релиз продукта или из него — все выбранные или ни одной. move — человек видел прежний релиз и выбрал другой. */
  async function setRelease(list: readonly BacklogItem[], releaseId: number | null, title: string, move: boolean): Promise<number> {
    if (busy.value || list.length === 0) return 0;
    invalidateQuick();
    busy.value = true;
    try {
      await api.devProductReleases.setTasks(list.map((i) => i.id), releaseId, { move });
      toast.success(releaseId === null ? t('{v0}: релиз снят', { v0: named(list, list.length) }) : t('{v0} → релиз «{v1}»', { v0: named(list, list.length), v1: title }));
      await load();
      opts.onChanged();
      return list.length;
    } catch (e) {
      toast.error(errorText(e, t('Не удалось изменить релиз')));
      await load();
      return 0;
    } finally {
      busy.value = false;
    }
  }

  async function takeToSprint(list: readonly BacklogItem[], sprint: BacklogSprint): Promise<number> {
    if (sprint.source === 'sprint') {
      if (busy.value || list.length === 0) return 0;
      invalidateQuick();
      busy.value = true;
      try {
        await api.devSprints.assignRecords(sprint.boardId, sprint.id, list.map((i) => i.id));
        toast.success(`${named(list, list.length)} → «${sprint.name}»`);
        await load();
        opts.onChanged();
        return list.length;
      } catch (e) {
        toast.error(errorText(e, t('Не удалось взять в спринт')));
        return 0;
      } finally {
        busy.value = false;
      }
    }
    const columnId = backlogColumnId(boardOf(sprint.boardId));
    if (columnId == null) { toast.error(t('У доски «{v0}» нет колонок', { v0: sprint.name })); return 0; }
    return act(list, (i) => moveWithReopenConsent(
      (consent) => api.boards.move(i.id, columnId, undefined, i.boardId ?? undefined, consent),
      (message, kind) => confirmAction(message, consentHelp(kind)),
    ), (n) => `${named(list, n)} → «${sprint.name}»`);
  }

  const removeFromSprint = (item: BacklogItem, sprint: BacklogSprint): Promise<number> => act(
    [item], () => api.devSprints.removeRecords(sprint.boardId, sprint.id, [item.id]), () => t('{v0} вернулась в бэклог', { v0: keyOf(item.id) }));

  /** Спринт, которому для запуска не хватает дат, цели или ёмкости: экран открывает окно (GitLab #391). */
  const startForm = ref<{ sprint: BacklogSprint; initial: SprintForm } | null>(null);

  async function startSprint(sprint: BacklogSprint): Promise<void> {
    if (busy.value) return;
    busy.value = true;
    try {
      const full = (await api.devSprints.list(sprint.boardId)).find((s) => s.id === sprint.id);
      const info = full ? sprintOfList(full) : null;
      if (info && sprintMissing(info).length > 0) {
        startForm.value = { sprint, initial: { name: info.name, startsOn: info.startsOn, endsOn: info.endsOn, goal: info.goal, capacity: info.capacity } };
        return;
      }
    } catch (e) {
      toast.error(errorText(e, t('Не удалось запустить спринт')));
      return;
    } finally {
      busy.value = false;
    }
    if (!(await confirmAction(t('Запустить «{v0}»?', { v0: sprint.name }), {
      effect: t('Спринт станет идущим, его задачи уйдут из бэклога.'),
      scope: t('{v0} этого спринта. Остальная очередь не меняется.', { v0: tasksText(sprint.tasks) }),
      undo: t('Завершите спринт на доске: недоделанное можно вернуть в бэклог.'),
    }, { confirmLabel: t('Запустить') }))) return;
    await launch(sprint);
  }

  async function launch(sprint: BacklogSprint, plan?: SprintForm): Promise<void> {
    if (busy.value) return;
    invalidateQuick();
    busy.value = true;
    try {
      if (plan) await api.devSprints.update(sprint.boardId, sprint.id, { ...plan, goal: plan.goal || null });
      await api.devSprints.start(sprint.boardId, sprint.id);
      startForm.value = null;
      toast.success(t('«{v0}» запущен', { v0: sprint.name }));
      await load();
      opts.onChanged();
    } catch (e) {
      toast.error(errorText(e, t('Не удалось запустить спринт')));
    } finally {
      busy.value = false;
    }
  }

  async function archive(list: readonly BacklogItem[]): Promise<number> {
    if (list.length === 0 || !(await confirmAction(
      list.length === 1 ? t('Убрать {v0} в архив?', { v0: keyOf(list[0]!.id) }) : t('Убрать в архив: {v0}?', { v0: tasksText(list.length) }), {
        effect: t('Задача получит статус «Отменена» и уйдёт из очереди. Из ERP ничего не удаляется.'),
        scope: list.length === 1 ? `«${list[0]!.title}»` : t('Только выбранные задачи.'),
        undo: t('Отбор «Архив» на этом экране → «Вернуть». Статус станет прежним.'),
      }, { confirmLabel: t('В архив') }))) return 0;
    const n = await act(list, async (i) => (await withOpenChildrenConsent(
      (closeChildren) => api.devBacklog.archive(i.id, closeChildren ? { closeChildren } : {}),
      (message) => confirmAction(message, CLOSE_WITH_CHILDREN_HELP),
    )) !== undefined, (k) => t('{v0}: в архиве', { v0: named(list, k) }));
    if (n > 0 && archived.value) await loadArchived();
    return n;
  }

  async function restore(item: ArchivedBacklogItem): Promise<void> {
    if (busy.value) return;
    invalidateQuick();
    busy.value = true;
    try {
      await api.devBacklog.restore(item.id);
      toast.success(t('{v0} вернулась из архива', { v0: keyOf(item.id) }));
      await Promise.all([load(), loadArchived()]);
      opts.onChanged();
    } catch (e) {
      toast.error(errorText(e, t('Не удалось вернуть из архива')));
    } finally {
      busy.value = false;
    }
  }

  async function returnToIntake(item: BacklogItem): Promise<number> {
    const reason = await openPromptDialog({
      title: t('Вернуть {v0} в «Разбор»?', { v0: keyOf(item.id) }),
      message: t('Задача уйдёт из очереди и снова встанет на разбор. Веха, оценка и место на доске останутся.'),
      placeholder: t('Что уточнить — по желанию'),
      confirmLabel: t('Вернуть в Разбор'),
      multiline: true,
    });
    if (reason === null) return 0;
    return act([item], () => api.devBacklog.returnToIntake(item.id, reason.trim() || undefined), () => t('{v0} снова в «Разборе»', { v0: keyOf(item.id) }));
  }

  /** Перестановка видна сразу; отказ сервера возвращает список, каким он был. */
  async function reorder(item: BacklogItem, place: Place): Promise<void> {
    if (!data.value || busy.value) return;
    invalidateQuick();
    const before = data.value;
    data.value = { ...before, items: moveLocally(before.items, item.id, place) };
    busy.value = true;
    try {
      await api.devBacklog.reorder(item.id, place);
      // Порядок карточек в колонке доски — этот же.
      opts.onChanged();
    } catch (e) {
      data.value = before;
      toast.error(errorText(e, t('Не удалось переставить задачу')));
    } finally {
      busy.value = false;
    }
  }

  const FIELD_DONE = { estimate: t('Оценка сохранена'), severity: t('Серьёзность сохранена'), component: t('Компонент сохранён'), acceptance: t('Критерий приёмки записан') } as const;
  function setField(item: BacklogItem, field: keyof typeof FIELD_DONE, value: string | number | null): Promise<number> {
    return act([item], () => (field === 'estimate'
      ? api.boards.setEstimate(item.id, value as number | null)
      : api.updateRecord(item.id, { data: { [field]: value } })), () => FIELD_DONE[field]);
  }

  /** Массовая оценка выбранных задач бэклога (GitLab #442). */
  function setEstimateMany(list: readonly BacklogItem[], value: number | null): Promise<number> {
    return act(
      list,
      (i) => api.boards.setEstimate(i.id, value),
      (n) => (value == null ? t('{v0}: оценка снята', { v0: named(list, n) }) : t('{v0}: оценка {v1}', { v0: named(list, n), v1: pointsText(value) })),
    );
  }

  async function refreshQuiet(expectedOp: number, epoch: number, project: number): Promise<void> {
    const mine = ++seq;
    try {
      const next = await api.devBacklog.list(project);
      if (mine === seq && epoch === projectEpoch && project === opts.projectId.value && quickInFlight.value === 0 && quickOpCounter === expectedOp) {
        data.value = next;
      }
    } catch {
      // Оптимистичная оценка уже записана на сервере и показана в списке.
    }
  }

  /**
   * Потоковая оценка без блокировки списка (GitLab #442): сразу обновляет строку,
   * сериализует PATCH по каждой задаче, хранит подтверждённый сервером baseline для
   * отката и тихо перечитывает суммы вех, когда очередь запросов пуста.
   */
  async function setEstimateQuick(item: BacklogItem, value: number | null): Promise<boolean> {
    if (busy.value || !item.canChange || !data.value) return false;
    const current = data.value.items.find((x) => x.id === item.id);
    if (!current || current.estimate === value) return true;
    const epoch = projectEpoch;
    const project = opts.projectId.value;
    const label = keyOf(item.id);
    if (!quickBase.has(item.id)) quickBase.set(item.id, current.estimate);
    const op = (quickSeq.get(item.id) ?? 0) + 1;
    quickSeq.set(item.id, op);
    quickOpCounter += 1;
    quickInFlight.value += 1;
    data.value = {
      ...data.value,
      items: data.value.items.map((x) => (x.id === item.id ? { ...x, estimate: value } : x)),
    };

    const prevChain = quickChains.get(item.id);
    let succeeded = false;
    const runStep = async (): Promise<void> => {
      try {
        if (epoch !== projectEpoch || quickSeq.get(item.id) !== op) return;
        await api.boards.setEstimate(item.id, value);
        succeeded = true;
        if (epoch === projectEpoch) {
          if (quickSeq.has(item.id)) quickBase.set(item.id, value);
          quickDirty = true;
        }
      } catch (e) {
        if (epoch === projectEpoch && quickSeq.get(item.id) === op && data.value) {
          const rollback = quickBase.get(item.id) ?? null;
          data.value = {
            ...data.value,
            items: data.value.items.map((x) => (x.id === item.id ? { ...x, estimate: rollback } : x)),
          };
        }
        toast.error(`${label}: ${errorText(e, t('не удалось сохранить оценку'))}`);
      } finally {
        if (epoch === projectEpoch) {
          if (!quickSeq.has(item.id) || quickSeq.get(item.id) === op) {
            quickBase.delete(item.id);
            quickChains.delete(item.id);
          }
          quickInFlight.value = Math.max(0, quickInFlight.value - 1);
          if (quickInFlight.value === 0 && quickDirty) {
            quickDirty = false;
            const snap = quickOpCounter;
            opts.onChanged();
            void refreshQuiet(snap, epoch, project);
          }
        }
      }
    };
    const step = prevChain ? prevChain.catch(() => undefined).then(runStep) : runStep();
    quickChains.set(item.id, step);
    await step;
    return succeeded;
  }

  // --- Завести новое ---

  /** Новая веха — карточка доски «Вехи» проекта; нет такой доски — заводим. */
  async function createMilestone(title: string, dueAt: string | null): Promise<number | null> {
    try {
      const board = opts.boards.value.find((b) => b.projectId === opts.projectId.value && b.kind === 'milestones' && !b.closedAt)
        ?? await api.boards.create({ name: t('Вехи'), kind: 'milestones', projectId: opts.projectId.value });
      const columnId = backlogColumnId(board);
      if (columnId == null) throw new Error(t('У доски вех нет колонок'));
      return (await api.boards.quickCard({ columnId, title, dueAt })).recordId;
    } catch (e) {
      toast.error(errorText(e, t('Не удалось завести веху')));
      return null;
    }
  }

  async function create(run: () => Promise<unknown>, done: string, failed: string): Promise<boolean> {
    if (busy.value) return false;
    invalidateQuick();
    busy.value = true;
    try {
      await run();
      toast.success(done);
      await load();
      opts.onChanged();
      return true;
    } catch (e) {
      toast.error(errorText(e, failed));
      return false;
    } finally {
      busy.value = false;
    }
  }
  function createTask(boardId: number, title: string): Promise<boolean> {
    return create(async () => {
      const columnId = backlogColumnId(boardOf(boardId));
      if (columnId == null) throw new Error(t('У доски нет колонок'));
      await api.boards.quickCard({ columnId, title });
    }, t('Задача в бэклоге'), t('Не удалось завести задачу'));
  }
  const createSprint = (boardId: number, body: { name: string; startsOn: string | null; endsOn: string | null }): Promise<boolean> =>
    create(() => api.devSprints.create(boardId, body), t('Спринт «{v0}» создан', { v0: body.name }), t('Не удалось создать спринт'));

  return {
    data, loading, error, busy, archived, archivedLoading, archivedError, workBoards, quickInFlight,
    load, loadArchived, keyOf, boardOf, canManageBoard,
    setMilestone, setRelease, takeToSprint, removeFromSprint, startSprint, archive, restore, returnToIntake, reorder, setField,
    setEstimateMany, setEstimateQuick,
    startForm, launch,
    createMilestone, createTask, createSprint,
  };
}
export type Backlog = ReturnType<typeof useBacklog>;
