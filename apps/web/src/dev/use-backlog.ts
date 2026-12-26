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
  const quickInFlight = ref(0);
  let projectEpoch = 0;
  let loadCalls = 0;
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
      if (mine === seq) error.value = errorText(e, 'Не удалось загрузить бэклог');
    } finally {
      loadCalls = Math.max(0, loadCalls - 1);
      if (loadCalls === 0) loading.value = false;
    }
  }

  async function loadArchived(): Promise<void> {
    const project = opts.projectId.value;
    try {
      const next = (await api.devBacklog.archived(project)).items;
      if (project === opts.projectId.value) archived.value = next;
    } catch (e) {
      toast.error(errorText(e, 'Не удалось загрузить архив'));
    }
  }

  watch(opts.projectId, () => {
    projectEpoch += 1;
    data.value = null;
    archived.value = null;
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
          failed.push(list.length === 1 ? errorText(e, 'Не получилось') : `${keyOf(item.id)}: ${errorText(e, 'ошибка')}`);
        }
      }
      if (ok > 0) toast.success(done(ok));
      if (failed.length > 0) {
        toast.error(list.length === 1 ? failed[0]! : `Не вышло с ${failed.length}: ${failed.slice(0, 3).join('; ')}`);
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
      milestoneId == null ? `${named(list, n)}: веха снята` : `${named(list, n)} → веха «${title}»`));
  }

  /** В релиз продукта или из него — все выбранные или ни одной. move — человек видел прежний релиз и выбрал другой. */
  async function setRelease(list: readonly BacklogItem[], releaseId: number | null, title: string, move: boolean): Promise<number> {
    if (busy.value || list.length === 0) return 0;
    invalidateQuick();
    busy.value = true;
    try {
      await api.devProductReleases.setTasks(list.map((i) => i.id), releaseId, { move });
      toast.success(releaseId === null ? `${named(list, list.length)}: релиз снят` : `${named(list, list.length)} → релиз «${title}»`);
      await load();
      opts.onChanged();
      return list.length;
    } catch (e) {
      toast.error(errorText(e, 'Не удалось изменить релиз'));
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
        toast.error(errorText(e, 'Не удалось взять в спринт'));
        return 0;
      } finally {
        busy.value = false;
      }
    }
    const columnId = backlogColumnId(boardOf(sprint.boardId));
    if (columnId == null) { toast.error(`У доски «${sprint.name}» нет колонок`); return 0; }
    return act(list, (i) => moveWithReopenConsent(
      (consent) => api.boards.move(i.id, columnId, undefined, i.boardId ?? undefined, consent),
      (message, kind) => confirmAction(message, consentHelp(kind)),
    ), (n) => `${named(list, n)} → «${sprint.name}»`);
  }

  const removeFromSprint = (item: BacklogItem, sprint: BacklogSprint): Promise<number> => act(
    [item], () => api.devSprints.removeRecords(sprint.boardId, sprint.id, [item.id]), () => `${keyOf(item.id)} вернулась в бэклог`);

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
      toast.error(errorText(e, 'Не удалось запустить спринт'));
      return;
    } finally {
      busy.value = false;
    }
    if (!(await confirmAction(`Запустить «${sprint.name}»?`, {
      effect: 'Спринт станет идущим, его задачи уйдут из бэклога.',
      scope: `${tasksText(sprint.tasks)} этого спринта. Остальная очередь не меняется.`,
      undo: 'Завершите спринт на доске: недоделанное можно вернуть в бэклог.',
    }, { confirmLabel: 'Запустить' }))) return;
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
      toast.success(`«${sprint.name}» запущен`);
      await load();
      opts.onChanged();
    } catch (e) {
      toast.error(errorText(e, 'Не удалось запустить спринт'));
    } finally {
      busy.value = false;
    }
  }

  async function archive(list: readonly BacklogItem[]): Promise<number> {
    if (list.length === 0 || !(await confirmAction(
      list.length === 1 ? `Убрать ${keyOf(list[0]!.id)} в архив?` : `Убрать в архив: ${tasksText(list.length)}?`, {
        effect: 'Задача получит статус «Отменена» и уйдёт из очереди. Из ERP ничего не удаляется.',
        scope: list.length === 1 ? `«${list[0]!.title}»` : 'Только выбранные задачи.',
        undo: 'Отбор «Архив» на этом экране → «Вернуть». Статус станет прежним.',
      }, { confirmLabel: 'В архив' }))) return 0;
    const n = await act(list, async (i) => (await withOpenChildrenConsent(
      (closeChildren) => api.devBacklog.archive(i.id, closeChildren ? { closeChildren } : {}),
      (message) => confirmAction(message, CLOSE_WITH_CHILDREN_HELP),
    )) !== undefined, (k) => `${named(list, k)}: в архиве`);
    if (n > 0 && archived.value) await loadArchived();
    return n;
  }

  async function restore(item: ArchivedBacklogItem): Promise<void> {
    if (busy.value) return;
    invalidateQuick();
    busy.value = true;
    try {
      await api.devBacklog.restore(item.id);
      toast.success(`${keyOf(item.id)} вернулась из архива`);
      await Promise.all([load(), loadArchived()]);
      opts.onChanged();
    } catch (e) {
      toast.error(errorText(e, 'Не удалось вернуть из архива'));
    } finally {
      busy.value = false;
    }
  }

  async function returnToIntake(item: BacklogItem): Promise<number> {
    const reason = await openPromptDialog({
      title: `Вернуть ${keyOf(item.id)} в «Разбор»?`,
      message: 'Задача уйдёт из очереди и снова встанет на разбор. Веха, оценка и место на доске останутся.',
      placeholder: 'Что уточнить — по желанию',
      confirmLabel: 'Вернуть в Разбор',
      multiline: true,
    });
    if (reason === null) return 0;
    return act([item], () => api.devBacklog.returnToIntake(item.id, reason.trim() || undefined), () => `${keyOf(item.id)} снова в «Разборе»`);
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
      toast.error(errorText(e, 'Не удалось переставить задачу'));
    } finally {
      busy.value = false;
    }
  }

  const FIELD_DONE = { estimate: 'Оценка сохранена', severity: 'Серьёзность сохранена', component: 'Компонент сохранён', acceptance: 'Критерий приёмки записан' } as const;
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
      (n) => (value == null ? `${named(list, n)}: оценка снята` : `${named(list, n)}: оценка ${pointsText(value)}`),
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
        toast.error(`${label}: ${errorText(e, 'не удалось сохранить оценку')}`);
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
        ?? await api.boards.create({ name: 'Вехи', kind: 'milestones', projectId: opts.projectId.value });
      const columnId = backlogColumnId(board);
      if (columnId == null) throw new Error('У доски вех нет колонок');
      return (await api.boards.quickCard({ columnId, title, dueAt })).recordId;
    } catch (e) {
      toast.error(errorText(e, 'Не удалось завести веху'));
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
      if (columnId == null) throw new Error('У доски нет колонок');
      await api.boards.quickCard({ columnId, title });
    }, 'Задача в бэклоге', 'Не удалось завести задачу');
  }
  const createSprint = (boardId: number, body: { name: string; startsOn: string | null; endsOn: string | null }): Promise<boolean> =>
    create(() => api.devSprints.create(boardId, body), `Спринт «${body.name}» создан`, 'Не удалось создать спринт');

  return {
    data, loading, error, busy, archived, workBoards, quickInFlight,
    load, loadArchived, keyOf, boardOf, canManageBoard,
    setMilestone, setRelease, takeToSprint, removeFromSprint, startSprint, archive, restore, returnToIntake, reorder, setField,
    setEstimateMany, setEstimateQuick,
    startForm, launch,
    createMilestone, createTask, createSprint,
  };
}
export type Backlog = ReturnType<typeof useBacklog>;
