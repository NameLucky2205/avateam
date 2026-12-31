<script setup lang="ts">
// Поставки релиза заказчику и обещания для внешнего проекта (GitLab #418, #449):
// установленная версия и отставание от актуального релиза, карточка подготовки поставки
// (состав, чек-лист install/upgrade/rollback, инструкция, известные ограничения) и список обещаний.
import { computed, reactive, ref, watch } from 'vue';
import { api } from '../api';
import type {
  CustomerDeliveryItem,
  CustomerPromiseItem,
  DeliveryChecklistItem,
  DeliveryChecklistPhase,
  DeliveryCompositionItem,
  DeliveryReleaseRef,
  DeliveryStatus,
  PromisesCounts,
  PromiseStatus,
  UpdateDeliveryPayload,
  UpdatePromisePayload,
} from '../api/dev-deliveries';
import type { ReleaseListItem } from '../api/dev-product-releases';
import {
  AlertTriangle, CalendarDays, CheckCircle2, ChevronDown, ChevronUp,
  ListChecks, Loader2, Package, Pencil, Plus, RefreshCw, RotateCcw, Trash2, X,
} from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import type { DevTone } from './dev-tones';
import { dayWithYear } from './dev-dates';
import { t, tp } from '@/i18n';

const props = defineProps<{
  projectId: number;
  customerId?: number | null;
  customerName?: string | null;
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
}>();

const DELIVERY_STATUS_META: Record<DeliveryStatus, { label: string; tone: DevTone }> = {
  planned: { label: t('Готовится'), tone: 'info' },
  delivered: { label: t('Поставлена'), tone: 'success' },
  rolled_back: { label: t('Откат'), tone: 'danger' },
};

const PHASE_META: Record<DeliveryChecklistPhase, { label: string; tone: DevTone }> = {
  install: { label: t('Установка'), tone: 'info' },
  upgrade: { label: t('Обновление'), tone: 'warning' },
  rollback: { label: t('Откат'), tone: 'danger' },
};

const PROMISE_STATUS_META: Record<PromiseStatus, { label: string; tone: DevTone }> = {
  open: { label: t('В работе'), tone: 'info' },
  at_risk: { label: t('Под риском'), tone: 'warning' },
  missed: { label: t('Сорвано'), tone: 'danger' },
  delivered: { label: t('Выполнено'), tone: 'success' },
};

const ENV_OPTIONS = [
  { value: 'prod', label: t('Прод (prod)') },
  { value: 'stage', label: t('Предпрод (stage)') },
  { value: 'test', label: t('Тест (test)') },
  { value: 'pilot', label: t('Пилот (pilot)') },
];

const DELIVERY_STATUS_OPTIONS: Array<{ value: DeliveryStatus; label: string }> = [
  { value: 'planned', label: t('Готовится к поставке') },
  { value: 'delivered', label: t('Поставлена заказчику') },
  { value: 'rolled_back', label: t('Откачена') },
];

const PHASE_OPTIONS: Array<{ value: DeliveryChecklistPhase; label: string }> = [
  { value: 'install', label: t('Установка') },
  { value: 'upgrade', label: t('Обновление') },
  { value: 'rollback', label: t('Откат') },
];

const PROMISE_STATUS_OPTIONS: Array<{ value: PromiseStatus; label: string }> = [
  { value: 'open', label: t('В работе') },
  { value: 'at_risk', label: t('Под риском') },
  { value: 'delivered', label: t('Выполнено') },
  { value: 'missed', label: t('Сорвано') },
];

type TabKey = 'deliveries' | 'promises';
const activeTab = ref<TabKey>('deliveries');

const deliveries = ref<CustomerDeliveryItem[]>([]);
const currentInstalled = ref<CustomerDeliveryItem | null>(null);
const latestProductVersion = ref<string | null>(null);
const promises = ref<CustomerPromiseItem[]>([]);
const promiseCounts = ref<PromisesCounts>({ all: 0, open: 0, atRisk: 0, missed: 0, delivered: 0 });
const canManage = ref(false);
const loading = ref(false);
const error = ref('');
const expandedDeliveryId = ref<number | null>(null);
const togglingChecklistKeys = ref<Set<string>>(new Set());
const deliveryToggleQueues = new Map<number, Promise<void>>();
const releases = ref<ReleaseListItem[]>([]);

let loadGen = 0;
async function load(): Promise<void> {
  if (!api.devDeliveries?.list || !api.devDeliveries?.listPromises) {
    deliveries.value = [];
    promises.value = [];
    return;
  }
  const gen = ++loadGen;
  loading.value = true;
  error.value = '';
  try {
    const [delRes, promRes] = await Promise.all([
      api.devDeliveries.list({ projectId: props.projectId }),
      api.devDeliveries.listPromises({ projectId: props.projectId }),
    ]);
    if (gen !== loadGen) return;
    deliveries.value = delRes.items;
    currentInstalled.value = delRes.currentInstalled;
    latestProductVersion.value = delRes.latestProductVersion;
    promises.value = promRes.items;
    promiseCounts.value = promRes.counts;
    canManage.value = delRes.canManage || promRes.canManage;
    if (expandedDeliveryId.value == null && delRes.items.length) {
      const planned = delRes.items.find((d) => d.status === 'planned');
      expandedDeliveryId.value = planned?.id ?? delRes.items[0]!.id;
    }
  } catch (e) {
    if (gen === loadGen) {
      error.value = e instanceof Error ? e.message : t('Не удалось загрузить поставки и обещания');
    }
  } finally {
    if (gen === loadGen) loading.value = false;
  }
}

watch(() => props.projectId, () => {
  expandedDeliveryId.value = null;
  releases.value = [];
  void load();
}, { immediate: true });

async function loadReleases(): Promise<void> {
  if (releases.value.length || !api.devProductReleases?.list) return;
  try {
    const res = await api.devProductReleases.list(props.projectId);
    releases.value = res.items;
  } catch {
    releases.value = [];
  }
}

const KEEP_HIDDEN_RELEASE = '__hidden__' as const;
type FormReleaseValue = number | null | typeof KEEP_HIDDEN_RELEASE;

function buildReleaseOptions(
  initial: FormReleaseValue,
  currentRef: DeliveryReleaseRef | null,
): Array<{ value: FormReleaseValue; label: string }> {
  const opts: Array<{ value: FormReleaseValue; label: string }> = [];
  if (initial === KEEP_HIDDEN_RELEASE) {
    opts.push({ value: KEEP_HIDDEN_RELEASE, label: `${t('Релиз')} ${t('недоступен')} · ${t('Не менять')}` });
  } else {
    opts.push({ value: null, label: t('Без привязки к релизу') });
  }
  if (currentRef && !releases.value.some((r) => r.id === currentRef.id)) {
    opts.push({
      value: currentRef.id,
      label: [currentRef.version || currentRef.name, currentRef.endsOn ? t('до {v0}', { v0: dayWithYear(currentRef.endsOn) }) : null].filter(Boolean).join(' · '),
    });
  }
  for (const r of releases.value) {
    opts.push({
      value: r.id,
      label: [r.version || r.name, r.endsOn ? t('до {v0}', { v0: dayWithYear(r.endsOn) }) : null].filter(Boolean).join(' · '),
    });
  }
  return opts;
}

const deliveryInitialRelease = ref<FormReleaseValue>(null);
const deliveryEditingRelease = ref<DeliveryReleaseRef | null>(null);
const promiseInitialRelease = ref<FormReleaseValue>(null);
const promiseEditingRelease = ref<DeliveryReleaseRef | null>(null);

const deliveryReleaseOptions = computed(() =>
  buildReleaseOptions(deliveryInitialRelease.value, deliveryEditingRelease.value),
);
const promiseReleaseOptions = computed(() =>
  buildReleaseOptions(promiseInitialRelease.value, promiseEditingRelease.value),
);

function lagText(behind: number): string {
  if (behind <= 0) return t('Актуальная версия');
  return t('Отстаёт на {v0} {v1}', { v0: behind, v1: tp(behind, ['версию', 'версии', 'версий'], ['version', 'versions']) });
}

function lagTone(behind: number): DevTone {
  if (behind <= 0) return 'success';
  return behind >= 2 ? 'danger' : 'warning';
}

function toggleExpanded(id: number): void {
  expandedDeliveryId.value = expandedDeliveryId.value === id ? null : id;
}

function isTogglingChecklistItem(deliveryId: number, itemId: string): boolean {
  return togglingChecklistKeys.value.has(`${deliveryId}:${itemId}`);
}

async function onToggleChecklistItem(
  delivery: CustomerDeliveryItem,
  item: DeliveryChecklistItem,
  nextDone: boolean = !item.done,
): Promise<void> {
  if (!canManage.value || !api.devDeliveries?.toggleChecklist) return;
  const deliveryId = delivery.id;
  const itemId = item.id;
  const key = `${deliveryId}:${itemId}`;
  if (togglingChecklistKeys.value.has(key)) return;
  const gen = loadGen;

  const pending = new Set(togglingChecklistKeys.value);
  pending.add(key);
  togglingChecklistKeys.value = pending;

  // Сериализуем переключения в рамках одной поставки, чтобы ответы не затирали друг друга (#700).
  const prev = deliveryToggleQueues.get(deliveryId) ?? Promise.resolve();
  const task = prev.catch(() => undefined).then(async () => {
    try {
      const updated = await api.devDeliveries.toggleChecklist(deliveryId, itemId, nextDone);
      if (gen !== loadGen) return;
      deliveries.value = deliveries.value.map((d) => (d.id === updated.id ? updated : d));
      if (currentInstalled.value?.id === updated.id) currentInstalled.value = updated;
    } catch (e) {
      if (gen === loadGen) {
        toast.error(e instanceof Error ? e.message : t('Не удалось обновить чек-лист'));
      }
    } finally {
      const next = new Set(togglingChecklistKeys.value);
      next.delete(key);
      togglingChecklistKeys.value = next;
    }
  });
  deliveryToggleQueues.set(deliveryId, task);
  void task.finally(() => {
    if (deliveryToggleQueues.get(deliveryId) === task) deliveryToggleQueues.delete(deliveryId);
  });
  return task;
}

async function markDeliveryStatus(delivery: CustomerDeliveryItem, status: DeliveryStatus): Promise<void> {
  if (!api.devDeliveries?.update) return;
  try {
    await api.devDeliveries.update(delivery.id, { status });
    toast.success(status === 'delivered' ? t('Версия {v0} отмечена поставленной', { v0: delivery.versionLabel }) : t('Статус поставки обновлён'));
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось изменить статус поставки'));
  }
}

const deletingDeliveryId = ref<number | null>(null);
const deletingPromiseId = ref<number | null>(null);

async function removeDelivery(delivery: CustomerDeliveryItem): Promise<void> {
  if (!api.devDeliveries?.remove || deletingDeliveryId.value != null) return;
  const ok = await confirmAction(t('Удалить поставку «{v0}»?', { v0: delivery.versionLabel }), {
    effect: t('Запись о поставке, её чек-лист и инструкция будут удалены.'),
    scope: t('Только поставка «{v0}». Связанные задачи и релиз не изменяются.', { v0: delivery.versionLabel }),
    undo: t('Восстановления нет — поставку придётся завести заново.'),
  }, { confirmLabel: t('Удалить'), destructive: true });
  if (!ok) return;
  deletingDeliveryId.value = delivery.id;
  try {
    await api.devDeliveries.remove(delivery.id);
    toast.success(t('Поставка удалена'));
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить поставку'));
  } finally {
    deletingDeliveryId.value = null;
  }
}

// --- Диалог создания / редактирования поставки ---
const deliveryDialogOpen = ref(false);
const editingDeliveryId = ref<number | null>(null);
const savingDelivery = ref(false);
const prefillingRelease = ref(false);
const deliveryFormError = ref('');
const newChecklistText = ref('');
const newChecklistPhase = ref<DeliveryChecklistPhase>('install');
const newCompTitle = ref('');

const deliveryForm = reactive<{
  releaseId: FormReleaseValue;
  versionLabel: string;
  environment: string;
  status: DeliveryStatus;
  instructions: string;
  knownIssues: string;
  composition: DeliveryCompositionItem[];
  checklist: DeliveryChecklistItem[];
}>({
  releaseId: null,
  versionLabel: '',
  environment: 'prod',
  status: 'planned',
  instructions: '',
  knownIssues: '',
  composition: [],
  checklist: [],
});

function openCreateDelivery(): void {
  editingDeliveryId.value = null;
  deliveryInitialRelease.value = null;
  deliveryEditingRelease.value = null;
  deliveryForm.releaseId = null;
  deliveryForm.versionLabel = '';
  deliveryForm.environment = 'prod';
  deliveryForm.status = 'planned';
  deliveryForm.instructions = '';
  deliveryForm.knownIssues = '';
  deliveryForm.composition = [];
  deliveryForm.checklist = [
    { id: 'chk-backup', text: t('Снять резервную копию БД перед обновлением'), done: false, phase: 'upgrade' },
    { id: 'chk-migrations', text: t('Применить миграции БД'), done: false, phase: 'install' },
    { id: 'chk-smoke', text: t('Проверить ключевые сценарии у заказчика'), done: false, phase: 'install' },
    { id: 'chk-rollback', text: t('Подготовить план отката'), done: false, phase: 'rollback' },
  ];
  newChecklistText.value = '';
  newCompTitle.value = '';
  deliveryFormError.value = '';
  deliveryDialogOpen.value = true;
  void loadReleases();
}

function openEditDelivery(d: CustomerDeliveryItem): void {
  editingDeliveryId.value = d.id;
  const initial: FormReleaseValue = d.releaseId != null ? d.releaseId : (d.releaseHidden ? KEEP_HIDDEN_RELEASE : null);
  deliveryInitialRelease.value = initial;
  deliveryEditingRelease.value = d.release;
  deliveryForm.releaseId = initial;
  deliveryForm.versionLabel = d.versionLabel;
  deliveryForm.environment = d.environment;
  deliveryForm.status = d.status;
  deliveryForm.instructions = d.instructions;
  deliveryForm.knownIssues = d.knownIssues;
  deliveryForm.composition = d.composition.map((c) => ({ ...c }));
  deliveryForm.checklist = d.checklist.map((c) => ({ ...c }));
  newChecklistText.value = '';
  newCompTitle.value = '';
  deliveryFormError.value = '';
  deliveryDialogOpen.value = true;
  void loadReleases();
}

async function applyReleasePrefill(releaseId: number | null): Promise<void> {
  if (releaseId == null || !api.devDeliveries?.releasePrefill) return;
  prefillingRelease.value = true;
  try {
    const pre = await api.devDeliveries.releasePrefill(releaseId);
    if (!deliveryForm.versionLabel.trim()) deliveryForm.versionLabel = pre.versionLabel;
    if (pre.composition.length) deliveryForm.composition = pre.composition;
    if (pre.knownIssues) deliveryForm.knownIssues = pre.knownIssues;
    if (!deliveryForm.checklist.length && pre.defaultChecklist.length) {
      deliveryForm.checklist = pre.defaultChecklist;
    }
    toast.success(t('Состав заполнен из релиза «{v0}»', { v0: pre.releaseName }));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось загрузить состав релиза'));
  } finally {
    prefillingRelease.value = false;
  }
}

function addChecklistRow(): void {
  const text = newChecklistText.value.trim();
  if (!text) return;
  deliveryForm.checklist.push({
    id: `chk-${Date.now()}-${deliveryForm.checklist.length + 1}`,
    text,
    done: false,
    phase: newChecklistPhase.value,
  });
  newChecklistText.value = '';
}

function removeChecklistRow(id: string): void {
  deliveryForm.checklist = deliveryForm.checklist.filter((c) => c.id !== id);
}

function addCompositionRow(): void {
  const title = newCompTitle.value.trim();
  if (!title) return;
  deliveryForm.composition.push({ recordId: null, key: null, title, kind: 'feature' });
  newCompTitle.value = '';
}

function removeCompositionRow(idx: number): void {
  deliveryForm.composition.splice(idx, 1);
}

async function submitDelivery(): Promise<void> {
  if (savingDelivery.value || !api.devDeliveries) return;
  const versionLabel = deliveryForm.versionLabel.trim();
  if (!versionLabel) {
    deliveryFormError.value = t('Укажите версию поставки');
    return;
  }
  savingDelivery.value = true;
  deliveryFormError.value = '';
  try {
    if (editingDeliveryId.value == null) {
      await api.devDeliveries.create({
        projectId: props.projectId,
        customerRecordId: props.customerId ?? undefined,
        releaseId: typeof deliveryForm.releaseId === 'number' ? deliveryForm.releaseId : null,
        versionLabel,
        environment: deliveryForm.environment,
        status: deliveryForm.status,
        composition: deliveryForm.composition,
        checklist: deliveryForm.checklist,
        instructions: deliveryForm.instructions,
        knownIssues: deliveryForm.knownIssues,
        autoFillFromRelease: false,
      });
      toast.success(t('Поставка добавлена'));
    } else {
      const releaseChanged = deliveryForm.releaseId !== deliveryInitialRelease.value;
      const patch: UpdateDeliveryPayload = {
        ...(releaseChanged && deliveryForm.releaseId !== KEEP_HIDDEN_RELEASE
          ? { releaseId: deliveryForm.releaseId }
          : {}),
        versionLabel,
        environment: deliveryForm.environment,
        status: deliveryForm.status,
        composition: deliveryForm.composition,
        checklist: deliveryForm.checklist,
        instructions: deliveryForm.instructions,
        knownIssues: deliveryForm.knownIssues,
      };
      await api.devDeliveries.update(editingDeliveryId.value, patch);
      toast.success(t('Поставка обновлена'));
    }
    deliveryDialogOpen.value = false;
    await load();
  } catch (e) {
    deliveryFormError.value = e instanceof Error ? e.message : t('Не удалось сохранить поставку');
  } finally {
    savingDelivery.value = false;
  }
}

// --- Диалог создания / редактирования обещания ---
const promiseDialogOpen = ref(false);
const editingPromiseId = ref<number | null>(null);
const savingPromise = ref(false);
const promiseFormError = ref('');

const promiseForm = reactive<{
  title: string;
  promisedDate: string;
  releaseId: FormReleaseValue;
  status: PromiseStatus;
  notes: string;
}>({
  title: '',
  promisedDate: '',
  releaseId: null,
  status: 'open',
  notes: '',
});

function openCreatePromise(): void {
  editingPromiseId.value = null;
  promiseInitialRelease.value = null;
  promiseEditingRelease.value = null;
  promiseForm.title = '';
  promiseForm.promisedDate = '';
  promiseForm.releaseId = null;
  promiseForm.status = 'open';
  promiseForm.notes = '';
  promiseFormError.value = '';
  promiseDialogOpen.value = true;
  void loadReleases();
}

function openEditPromise(p: CustomerPromiseItem): void {
  editingPromiseId.value = p.id;
  const initial: FormReleaseValue = p.releaseId != null ? p.releaseId : (p.releaseHidden ? KEEP_HIDDEN_RELEASE : null);
  promiseInitialRelease.value = initial;
  promiseEditingRelease.value = p.release;
  promiseForm.title = p.title;
  promiseForm.promisedDate = p.promisedDate ?? '';
  promiseForm.releaseId = initial;
  promiseForm.status = p.status;
  promiseForm.notes = p.notes;
  promiseFormError.value = '';
  promiseDialogOpen.value = true;
  void loadReleases();
}

async function submitPromise(): Promise<void> {
  if (savingPromise.value || !api.devDeliveries) return;
  const title = promiseForm.title.trim();
  if (!title) {
    promiseFormError.value = t('Укажите суть обещания');
    return;
  }
  savingPromise.value = true;
  promiseFormError.value = '';
  try {
    if (editingPromiseId.value == null) {
      await api.devDeliveries.createPromise({
        projectId: props.projectId,
        customerRecordId: props.customerId ?? undefined,
        releaseId: typeof promiseForm.releaseId === 'number' ? promiseForm.releaseId : null,
        title,
        promisedDate: promiseForm.promisedDate || null,
        status: promiseForm.status,
        notes: promiseForm.notes,
      });
      toast.success(t('Обещание зафиксировано'));
    } else {
      const releaseChanged = promiseForm.releaseId !== promiseInitialRelease.value;
      const patch: UpdatePromisePayload = {
        ...(releaseChanged && promiseForm.releaseId !== KEEP_HIDDEN_RELEASE
          ? { releaseId: promiseForm.releaseId }
          : {}),
        title,
        promisedDate: promiseForm.promisedDate || null,
        status: promiseForm.status,
        notes: promiseForm.notes,
      };
      await api.devDeliveries.updatePromise(editingPromiseId.value, patch);
      toast.success(t('Обещание обновлено'));
    }
    promiseDialogOpen.value = false;
    await load();
  } catch (e) {
    promiseFormError.value = e instanceof Error ? e.message : t('Не удалось сохранить обещание');
  } finally {
    savingPromise.value = false;
  }
}

async function markPromiseDelivered(p: CustomerPromiseItem): Promise<void> {
  if (!api.devDeliveries?.updatePromise) return;
  try {
    await api.devDeliveries.updatePromise(p.id, { status: 'delivered' });
    toast.success(t('Обещание отмечено выполненным'));
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось обновить обещание'));
  }
}

async function removePromise(p: CustomerPromiseItem): Promise<void> {
  if (!api.devDeliveries?.removePromise || deletingPromiseId.value != null) return;
  const ok = await confirmAction(t('Удалить обещание «{v0}»?', { v0: p.title }), {
    effect: t('Обещание заказчику будет удалено из списка контроля сроков.'),
    scope: t('Только обещание «{v0}». Связанная задача остаётся в работе.', { v0: p.title }),
    undo: t('Восстановления нет — обещание придётся добавить заново.'),
  }, { confirmLabel: t('Удалить'), destructive: true });
  if (!ok) return;
  deletingPromiseId.value = p.id;
  try {
    await api.devDeliveries.removePromise(p.id);
    toast.success(t('Обещание удалено'));
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить обещание'));
  } finally {
    deletingPromiseId.value = null;
  }
}

const slippingPromisesCount = computed(() => promiseCounts.value.atRisk + promiseCounts.value.missed);
const deliveryTabOptions = computed<ReadonlyArray<SegmentedOption<'deliveries' | 'promises'>>>(() => [
  { value: 'deliveries', label: t('Поставки'), badge: deliveries.value.length, testId: 'deliveries-tab-btn' },
  { value: 'promises', label: t('Обещания'), badge: promiseCounts.value.all, testId: 'promises-tab-btn' },
]);
</script>

<template>
  <Card class="overflow-hidden" data-test="dev-deliveries-section">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/60 bg-muted/50 px-4 py-2 text-xs text-muted-foreground">
      <div class="flex min-w-0 grow items-center gap-2">
        <Package class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <h2 class="truncate text-xs font-semibold uppercase tracking-wide"> {{ t('Поставки заказчику и обещания') }}<template v-if="customerName"> · {{ customerName }}</template>
        </h2>
      </div>
      <div v-if="canManage" class="flex flex-wrap items-center gap-1.5">
        <Button type="button" size="sm" variant="outline" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" data-test="promise-create-btn" @click="openCreatePromise">
          <Plus aria-hidden="true" /> {{ t('Обещание') }} </Button>
        <Button type="button" variant="default" size="sm" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" data-test="delivery-create-btn" @click="openCreateDelivery">
          <Plus aria-hidden="true" /> {{ t('Поставка') }} </Button>
      </div>
    </div>

    <!-- Сводная полоса: текущая версия у заказчика + отставание + риски по обещаниям -->
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5 text-xs">
      <div class="flex flex-wrap items-center gap-2" data-test="delivery-current-summary">
        <template v-if="currentInstalled">
          <span class="text-muted-foreground">{{ t('У заказчика сейчас:') }}</span>
          <strong class="font-semibold text-foreground">{{ currentInstalled.versionLabel }}</strong>
          <span class="rounded border border-border bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{{ currentInstalled.environment }}</span>
          <DevTag
            v-if="currentInstalled.latestProductVersion"
            small
            :tone="lagTone(currentInstalled.versionsBehind)"
            data-test="delivery-lag-badge"
          >
            {{ lagText(currentInstalled.versionsBehind) }}
          </DevTag>
          <span v-if="latestProductVersion && currentInstalled.versionsBehind > 0" class="text-muted-foreground"> {{ t('(актуальная:') }} {{ latestProductVersion }})
          </span>
        </template>
        <span v-else class="text-muted-foreground"> {{ t('Установленная у заказчика версия ещё не зафиксирована.') }} <template v-if="latestProductVersion"> {{ t('Актуальная версия продукта:') }} {{ latestProductVersion }}.</template>
        </span>
      </div>

      <div class="flex flex-wrap items-center gap-1.5">
        <SegmentedControl
          v-model="activeTab"
          :options="deliveryTabOptions"
          mode="tab"
          size="sm"
          :aria-label="t('Разделы поставок заказчику')"
        />
        <Badge
          v-if="slippingPromisesCount > 0"
          variant="soft-danger"
          class="tabular-nums"
          :title="t('Обещаний под риском или просрочено')"
          data-test="promises-slip-badge"
        >
          {{ slippingPromisesCount }}
        </Badge>
      </div>
    </div>

    <Banner v-if="error" tone="danger" class="m-4">
      {{ error }}
      <template #actions>
        <Button type="button" size="sm" variant="destructive-soft" @click="load">{{ t('Повторить') }}</Button>
      </template>
    </Banner>
    <div v-else-if="loading && !deliveries.length && !promises.length" class="flex items-center gap-2 px-4 py-5 text-xs text-muted-foreground">
      <Loader2 class="size-3.5 animate-spin" aria-hidden="true" /> {{ t('Загружаем поставки и обещания…') }} </div>

    <!-- Вкладка 1: Поставки и карточка подготовки -->
    <template v-else-if="activeTab === 'deliveries'">
      <p v-if="!deliveries.length" class="px-4 py-5 text-sm text-muted-foreground" data-test="deliveries-empty"> {{ t('Поставок по этому проекту пока нет. Создайте поставку, чтобы зафиксировать версию у заказчика, состав и чек-лист обновления.') }} </p>
      <ul v-else class="divide-y divide-border/60">
        <li
          v-for="d in deliveries"
          :key="d.id"
          class="px-4 py-3 text-sm"
          :data-test="`delivery-row-${d.id}`"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                class="h-auto min-h-7 max-w-full gap-1.5 whitespace-normal rounded border-0 p-0 text-left text-sm font-semibold text-foreground hover:bg-transparent hover:text-primary active:bg-transparent motion-safe:active:translate-y-0"
                :aria-expanded="expandedDeliveryId === d.id"
                :data-test="`delivery-toggle-${d.id}`"
                @click="toggleExpanded(d.id)"
              >
                <ChevronUp v-if="expandedDeliveryId === d.id" class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <ChevronDown v-else class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span>{{ d.versionLabel }}</span>
              </Button>
              <span class="rounded border border-border bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{{ d.environment }}</span>
              <DevTag small :tone="DELIVERY_STATUS_META[d.status].tone" :data-test="`delivery-status-${d.id}`">
                {{ DELIVERY_STATUS_META[d.status].label }}
              </DevTag>
              <DevTag
                v-if="d.status === 'delivered' && d.versionsBehind > 0"
                small
                :tone="lagTone(d.versionsBehind)"
                :data-test="`delivery-row-lag-${d.id}`"
              >
                {{ lagText(d.versionsBehind) }}
              </DevTag>
              <span v-if="d.checklistTotal > 0" class="inline-flex items-center gap-1 text-xs tabular-nums text-muted-foreground">
                <ListChecks class="size-3.5" aria-hidden="true" />
                {{ d.checklistDone }}/{{ d.checklistTotal }}
              </span>
              <span v-if="d.deliveredAt" class="text-xs text-muted-foreground" :data-test="`delivery-date-${d.id}`">
                · {{ dayWithYear(d.deliveredAt) }}
              </span>
              <span v-if="d.release" class="text-xs text-muted-foreground"> {{ t('· Релиз:') }} {{ d.release.version || d.release.name }}
              </span>
              <span v-else-if="d.releaseHidden" class="text-xs text-muted-foreground" :data-test="`delivery-release-hidden-${d.id}`"> {{ t('· Релиз:') }} {{ t('недоступен') }}
              </span>
            </div>

            <div v-if="canManage" class="flex flex-wrap items-center gap-1">
              <Button
                v-if="d.status === 'planned'"
                type="button"
                size="sm"
                variant="outline"
                class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
                :data-test="`delivery-mark-delivered-${d.id}`"
                @click="markDeliveryStatus(d, 'delivered')"
              >
                <CheckCircle2 aria-hidden="true" /> {{ t('Поставлена') }} </Button>
              <Button
                v-if="d.status === 'delivered'"
                type="button"
                size="sm"
                variant="ghost"
                class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
                :data-test="`delivery-rollback-${d.id}`"
                @click="markDeliveryStatus(d, 'rolled_back')"
              >
                <RotateCcw aria-hidden="true" /> {{ t('Откат') }} </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
                :aria-label="t('Редактировать поставку')"
                :title="t('Редактировать поставку')"
                :data-test="`delivery-edit-${d.id}`"
                @click="openEditDelivery(d)"
              >
                <Pencil aria-hidden="true" />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                class="text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :aria-label="t('Удалить поставку')"
                :title="t('Удалить поставку')"
                :disabled="deletingDeliveryId === d.id"
                :data-test="`delivery-delete-${d.id}`"
                @click="removeDelivery(d)"
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
          </div>

          <!-- Карточка подготовки поставки (#449): состав, чек-лист, инструкция, известные ограничения -->
          <div
            v-if="expandedDeliveryId === d.id"
            class="mt-3 grid gap-3 rounded-md bg-muted/30 p-3 text-xs lg:grid-cols-2"
            :data-test="`delivery-prep-card-${d.id}`"
          >
            <div class="space-y-3">
              <div>
                <h3 class="font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Состав поставки (') }}{{ d.composition.length }})
                </h3>
                <ul v-if="d.composition.length" class="mt-1.5 space-y-1">
                  <li v-for="(item, idx) in d.composition" :key="`${item.recordId ?? idx}-${item.title}`" class="flex items-start gap-2">
                    <DevTag small :tone="item.kind === 'fix' ? 'info' : 'success'" class="mt-0.5 shrink-0">
                      {{ item.kind === 'fix' ? t('Исправление') : t('Новое') }}
                    </DevTag>
                    <Button
                      v-if="item.recordId != null"
                      type="button"
                      variant="link"
                      size="xs"
                      class="block h-auto min-h-6 min-w-0 flex-1 border-0 rounded p-0 text-left text-xs font-normal whitespace-normal text-foreground hover:text-primary"
                      @click="emit('open-record', item.recordId)"
                    >
                      <span v-if="item.key" class="mr-1 font-medium tabular-nums text-muted-foreground">{{ item.key }}</span>{{ item.title }}
                    </Button>
                    <span v-else class="min-w-0 flex-1 py-0.5 text-foreground">{{ item.title }}</span>
                  </li>
                </ul>
                <p v-else class="mt-1 text-muted-foreground">{{ t('Состав поставки пока не заполнен.') }}</p>
              </div>

              <div v-if="d.instructions">
                <h3 class="font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Инструкция по установке / обновлению') }}</h3>
                <p class="mt-1 whitespace-pre-line break-words rounded-md bg-muted/50 px-2.5 py-2 text-foreground">
                  {{ d.instructions }}
                </p>
              </div>

              <div v-if="d.knownIssues">
                <h3 class="font-semibold uppercase tracking-wide text-status-warning-fg">{{ t('Известные ограничения') }}</h3>
                <p class="mt-1 whitespace-pre-line break-words rounded-md bg-status-warning-bg px-2.5 py-2 text-status-warning-fg">
                  {{ d.knownIssues }}
                </p>
              </div>
            </div>

            <div>
              <h3 class="font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Чек-лист поставки (') }}{{ d.checklistDone }}/{{ d.checklistTotal }})
              </h3>
              <ul v-if="d.checklist.length" class="mt-1.5 divide-y divide-border/50">
                <li
                  v-for="chk in d.checklist"
                  :key="chk.id"
                  class="flex items-start gap-2 py-1.5"
                >
                  <Checkbox
                    :model-value="chk.done"
                    :disabled="!canManage || isTogglingChecklistItem(d.id, chk.id)"
                    :aria-label="chk.text"
                    :data-test="`delivery-chk-${d.id}-${chk.id}`"
                    @update:model-value="(val) => onToggleChecklistItem(d, chk, val === true)"
                  />
                  <div class="min-w-0 flex-1 pt-0.5">
                    <span :class="chk.done ? 'line-through text-muted-foreground' : 'text-foreground'">{{ chk.text }}</span>
                  </div>
                  <DevTag small :tone="PHASE_META[chk.phase].tone" class="shrink-0">
                    {{ PHASE_META[chk.phase].label }}
                  </DevTag>
                </li>
              </ul>
              <p v-else class="mt-1 text-muted-foreground">{{ t('Пунктов чек-листа пока нет.') }}</p>
            </div>
          </div>
        </li>
      </ul>
    </template>

    <!-- Вкладка 2: Обещания заказчику (#418) -->
    <template v-else>
      <p v-if="!promises.length" class="px-4 py-5 text-sm text-muted-foreground" data-test="promises-empty"> {{ t('Обещаний заказчику пока нет. Зафиксируйте договорённость и привяжите к релизу, чтобы вовремя увидеть сдвиг сроков.') }} </p>
      <ul v-else class="divide-y divide-border/60">
        <li
          v-for="p in promises"
          :key="p.id"
          class="px-4 py-3 text-sm"
          :data-test="`promise-row-${p.id}`"
        >
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="min-w-0 flex-1 basis-60">
              <div class="flex flex-wrap items-center gap-2">
                <span class="font-medium text-foreground">{{ p.title }}</span>
                <DevTag small :tone="PROMISE_STATUS_META[p.effectiveStatus].tone" :data-test="`promise-status-${p.id}`">
                  {{ PROMISE_STATUS_META[p.effectiveStatus].label }}
                </DevTag>
              </div>
              <p class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                <span v-if="p.promisedDate" class="inline-flex items-center gap-1">
                  <CalendarDays class="size-3.5" aria-hidden="true" /> {{ t('Обещано к') }} {{ dayWithYear(p.promisedDate) }}
                </span>
                <span v-if="p.release"> {{ t('· Релиз:') }} {{ p.release.version || p.release.name }}
                  <template v-if="p.release.endsOn"> {{ t('(срок') }} {{ dayWithYear(p.release.endsOn) }})</template>
                </span>
                <span v-else-if="p.releaseHidden" :data-test="`promise-release-hidden-${p.id}`"> {{ t('· Релиз:') }} {{ t('недоступен') }}
                </span>
              </p>
              <p
                v-if="p.slipReason"
                class="mt-1.5 inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs"
                :class="p.missed
                  ? 'border-status-danger-border bg-status-danger-bg text-status-danger-fg'
                  : 'border-status-warning-border bg-status-warning-bg text-status-warning-fg'"
                :data-test="`promise-slip-${p.id}`"
              >
                <AlertTriangle class="size-3.5 shrink-0" aria-hidden="true" />
                <span>{{ p.slipReason }}</span>
              </p>
              <p v-if="p.notes" class="mt-1 whitespace-pre-line break-words text-xs text-muted-foreground">{{ p.notes }}</p>
            </div>

            <div v-if="canManage" class="flex flex-wrap items-center gap-1">
              <Button
                v-if="p.status !== 'delivered'"
                type="button"
                size="sm"
                variant="outline"
                class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
                :data-test="`promise-done-${p.id}`"
                @click="markPromiseDelivered(p)"
              >
                <CheckCircle2 aria-hidden="true" /> {{ t('Выполнено') }} </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
                :aria-label="t('Редактировать обещание')"
                :title="t('Редактировать обещание')"
                :data-test="`promise-edit-${p.id}`"
                @click="openEditPromise(p)"
              >
                <Pencil aria-hidden="true" />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                class="text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :aria-label="t('Удалить обещание')"
                :title="t('Удалить обещание')"
                :disabled="deletingPromiseId === p.id"
                :data-test="`promise-delete-${p.id}`"
                @click="removePromise(p)"
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
          </div>
        </li>
      </ul>
    </template>

    <!-- Диалог создания / редактирования поставки -->
    <Dialog v-model:open="deliveryDialogOpen">
      <DialogContent class="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{{ editingDeliveryId == null ? t('Новая поставка заказчику') : t('Редактировать поставку') }}</DialogTitle>
        </DialogHeader>
        <form class="grid gap-3 text-sm" @submit.prevent="submitDelivery">
          <Banner v-if="deliveryFormError" tone="danger">{{ deliveryFormError }}</Banner>
          <div class="grid gap-3 sm:grid-cols-2">
            <div class="grid gap-1 text-xs text-muted-foreground">
              <span>{{ t('Связанный релиз') }}</span>
              <div class="flex items-center gap-1.5">
                <DevSelect
                  v-model="deliveryForm.releaseId"
                  :options="deliveryReleaseOptions"
                  :aria-label="t('Связанный релиз')"
                  class="h-9 min-w-0 flex-1"
                  data-test="delivery-release-select"
                  @change="(val) => { if (editingDeliveryId == null && typeof val === 'number') void applyReleasePrefill(val); }"
                />
                <Button
                  v-if="typeof deliveryForm.releaseId === 'number'"
                  type="button"
                  size="default"
                  variant="outline"
                  class="px-3 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :disabled="prefillingRelease"
                  data-test="delivery-prefill-btn"
                  @click="applyReleasePrefill(deliveryForm.releaseId)"
                >
                  <RefreshCw :class="prefillingRelease ? 'animate-spin' : ''" aria-hidden="true" /> {{ t('Из релиза') }} </Button>
              </div>
            </div>
            <label class="grid gap-1 text-xs text-muted-foreground"> {{ t('Версия поставки') }} <Input
                v-model="deliveryForm.versionLabel"
                maxlength="120"
                :placeholder="t('Например: v2.4.0')"
                class="text-sm text-foreground"
                data-test="delivery-version-input"
              />
            </label>
          </div>

          <div class="grid gap-3 sm:grid-cols-2">
            <div class="grid gap-1 text-xs text-muted-foreground">
              <span>{{ t('Среда') }}</span>
              <DevSelect
                v-model="deliveryForm.environment"
                :options="ENV_OPTIONS"
                :aria-label="t('Среда установки')"
                class="h-9"
                data-test="delivery-env-select"
              />
            </div>
            <div class="grid gap-1 text-xs text-muted-foreground">
              <span>{{ t('Статус') }}</span>
              <DevSelect
                v-model="deliveryForm.status"
                :options="DELIVERY_STATUS_OPTIONS"
                :aria-label="t('Статус поставки')"
                class="h-9"
                data-test="delivery-status-select"
              />
            </div>
          </div>

          <!-- Редактор состава -->
          <div class="grid gap-1.5 text-xs">
            <span class="font-medium text-muted-foreground">{{ t('Состав поставки (') }}{{ deliveryForm.composition.length }})</span>
            <div class="flex gap-1.5">
              <Input
                v-model="newCompTitle"
                :placeholder="t('Добавить пункт состава…')"
                class="h-8 text-xs text-foreground"
                @keydown.enter.prevent="addCompositionRow"
              />
              <Button type="button" size="sm" variant="outline" @click="addCompositionRow">{{ t('Добавить') }}</Button>
            </div>
            <ul v-if="deliveryForm.composition.length" class="max-h-32 space-y-1 overflow-y-auto rounded-md border border-border p-2">
              <li v-for="(item, idx) in deliveryForm.composition" :key="idx" class="flex items-center gap-2">
                <span class="min-w-0 flex-1 truncate text-foreground">
                  <template v-if="item.key">{{ item.key }} · </template>{{ item.title }}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="size-6 shrink-0 rounded text-muted-foreground hover:text-destructive [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :aria-label="t('Убрать пункт состава')"
                  @click="removeCompositionRow(idx)"
                >
                  <X aria-hidden="true" />
                </Button>
              </li>
            </ul>
          </div>

          <!-- Редактор чек-листа -->
          <div class="grid gap-1.5 text-xs">
            <span class="font-medium text-muted-foreground">{{ t('Чек-лист установки / обновления / отката') }}</span>
            <div class="flex flex-wrap gap-1.5">
              <Input
                v-model="newChecklistText"
                :placeholder="t('Новый пункт чек-листа…')"
                class="h-8 min-w-44 flex-1 text-xs text-foreground"
                @keydown.enter.prevent="addChecklistRow"
              />
              <DevSelect
                v-model="newChecklistPhase"
                :options="PHASE_OPTIONS"
                :aria-label="t('Этап чек-листа')"
                class="w-36"
              />
              <Button type="button" size="sm" variant="outline" @click="addChecklistRow">{{ t('Добавить') }}</Button>
            </div>
            <ul v-if="deliveryForm.checklist.length" class="max-h-36 space-y-1 overflow-y-auto rounded-md border border-border p-2">
              <li v-for="chk in deliveryForm.checklist" :key="chk.id" class="flex items-center gap-2">
                <DevTag small :tone="PHASE_META[chk.phase].tone" class="shrink-0">{{ PHASE_META[chk.phase].label }}</DevTag>
                <span class="min-w-0 flex-1 truncate text-foreground">{{ chk.text }}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="size-6 shrink-0 rounded text-muted-foreground hover:text-destructive [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :aria-label="t('Удалить пункт чек-листа')"
                  @click="removeChecklistRow(chk.id)"
                >
                  <X aria-hidden="true" />
                </Button>
              </li>
            </ul>
          </div>

          <label class="grid gap-1 text-xs text-muted-foreground"> {{ t('Инструкция по установке / обновлению') }} <Textarea
              v-model="deliveryForm.instructions"
              rows="3"
              :placeholder="t('Пошаговые команды, переменные окружения, проверки…')"
              class="text-sm text-foreground"
              data-test="delivery-instructions-input"
            />
          </label>
          <label class="grid gap-1 text-xs text-muted-foreground"> {{ t('Известные ограничения') }} <Textarea
              v-model="deliveryForm.knownIssues"
              rows="2"
              :placeholder="t('Что не вошло или требует внимания на стороне заказчика')"
              class="text-sm text-foreground"
              data-test="delivery-known-issues-input"
            />
          </label>
          <DialogFooter>
            <Button type="button" variant="ghost" size="default" :disabled="savingDelivery" @click="deliveryDialogOpen = false">{{ t('Отмена') }}</Button>
            <Button type="submit" variant="default" size="default" :disabled="savingDelivery || !deliveryForm.versionLabel.trim()" data-test="delivery-submit-btn">
              {{ savingDelivery ? t('Сохраняем…') : t('Сохранить') }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <!-- Диалог создания / редактирования обещания -->
    <Dialog v-model:open="promiseDialogOpen">
      <DialogContent class="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{{ editingPromiseId == null ? t('Новое обещание заказчику') : t('Редактировать обещание') }}</DialogTitle>
        </DialogHeader>
        <form class="grid gap-3 text-sm" @submit.prevent="submitPromise">
          <Banner v-if="promiseFormError" tone="danger">{{ promiseFormError }}</Banner>
          <label class="grid gap-1 text-xs text-muted-foreground">
            {{ t('Что обещано заказчику') }}
            <Input
              v-model="promiseForm.title"
              maxlength="300"
              :placeholder="t('Например: Выгрузка актов сверки в 1С')"
              class="text-sm text-foreground"
              data-test="promise-title-input"
            />
          </label>
          <div class="grid gap-3 sm:grid-cols-2">
            <label class="grid gap-1 text-xs text-muted-foreground"> {{ t('Обещанная дата') }} <Input
                v-model="promiseForm.promisedDate"
                type="date"
                class="text-sm text-foreground"
                data-test="promise-date-input"
              />
            </label>
            <div class="grid gap-1 text-xs text-muted-foreground">
              <span>{{ t('Статус') }}</span>
              <DevSelect
                v-model="promiseForm.status"
                :options="PROMISE_STATUS_OPTIONS"
                :aria-label="t('Статус обещания')"
                class="h-9"
                data-test="promise-status-select"
              />
            </div>
          </div>
          <div class="grid gap-1 text-xs text-muted-foreground">
            <span>{{ t('Связанный релиз (для контроля сдвига сроков)') }}</span>
            <DevSelect
              v-model="promiseForm.releaseId"
              :options="promiseReleaseOptions"
              :aria-label="t('Связанный релиз обещания')"
              class="h-9"
              data-test="promise-release-select"
            />
          </div>
          <label class="grid gap-1 text-xs text-muted-foreground"> {{ t('Заметки') }} <Textarea
              v-model="promiseForm.notes"
              rows="2"
              maxlength="4000"
              :placeholder="t('Кто обещал, контекст, ссылка на переписку')"
              class="text-sm text-foreground"
              data-test="promise-notes-input"
            />
          </label>
          <DialogFooter>
            <Button type="button" variant="ghost" size="default" :disabled="savingPromise" @click="promiseDialogOpen = false">{{ t('Отмена') }}</Button>
            <Button type="submit" variant="default" size="default" :disabled="savingPromise || !promiseForm.title.trim()" data-test="promise-submit-btn">
              {{ savingPromise ? t('Сохраняем…') : t('Сохранить') }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </Card>
</template>
