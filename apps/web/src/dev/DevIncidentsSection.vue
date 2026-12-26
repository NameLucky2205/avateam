<script setup lang="ts">
// Сбои на проде: запись, выкладка, причина, урок, связанные задачи и MTTR (GitLab #448).
import { computed, onMounted, reactive, ref, watch } from 'vue';
import {
  DEV_INCIDENT_SEVERITIES,
  DEV_INCIDENT_STATUSES,
  devIncidentStatusLabel,
  formatMttrMinutes,
  type DevIncidentSeverity,
  type DevIncidentStatus,
  type DevIncidentTaskKind,
} from '@avateam/shared';
import { api } from '../api';
import type {
  DevIncidentDeployment,
  DevIncidentItem,
  DevIncidentsListResult,
} from '../api/dev-incidents';
import { AlertTriangle, ExternalLink, Loader2, Plus, Trash2, Wrench } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import ReportBlock from './ReportBlock.vue';
import DevTag from './DevTag.vue';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  projectId?: number | null;
  projects?: ReadonlyArray<{ id: number; name: string }>;
}>();

const emit = defineEmits<{ 'open-record': [id: number] }>();

const data = ref<DevIncidentsListResult | null>(null);
const loading = ref(false);
const error = ref('');
const statusFilter = ref<DevIncidentStatus | ''>('');
const projectOptions = ref<Array<{ id: number; name: string }>>([]);
const deployments = ref<DevIncidentDeployment[]>([]);
const editingDeployment = ref<DevIncidentDeployment | null>(null);
const spawningKey = ref<string | null>(null);
const deletingId = ref<number | null>(null);

const dialogOpen = ref(false);
const editingId = ref<number | null>(null);
const saving = ref(false);
const formError = ref('');

let listGen = 0;
let deployGen = 0;

const form = reactive<{
  projectId: string;
  title: string;
  severity: DevIncidentSeverity;
  status: DevIncidentStatus;
  startedAt: string;
  resolvedAt: string;
  affected: string;
  impact: string;
  deploymentId: string;
  deployRef: string;
  rootCause: string;
  lesson: string;
}>({
  projectId: '',
  title: '',
  severity: 'P1',
  status: 'open',
  startedAt: '',
  resolvedAt: '',
  affected: '',
  impact: '',
  deploymentId: '',
  deployRef: '',
  rootCause: '',
  lesson: '',
});

const availableProjects = computed(() => {
  if (props.projects?.length) return props.projects;
  return projectOptions.value;
});

const deploymentOptions = computed<DevIncidentDeployment[]>(() => {
  const current = editingDeployment.value;
  if (!current || deployments.value.some((d) => d.id === current.id)) return deployments.value;
  return [current, ...deployments.value];
});

function toLocalDateTimeInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalDateTimeInput(val: string): string | null {
  const trimmed = val.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(intlLocale(), { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function statusTone(status: DevIncidentStatus): 'danger' | 'warning' | 'success' {
  if (status === 'open') return 'danger';
  if (status === 'mitigated') return 'warning';
  return 'success';
}

function severityTone(sev: DevIncidentSeverity): 'danger' | 'warning' | 'neutral' {
  if (sev === 'P0') return 'danger';
  if (sev === 'P1') return 'warning';
  return 'neutral';
}

async function load(): Promise<void> {
  if (!api.devIncidents?.list) return;
  const gen = ++listGen;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.devIncidents.list({
      projectId: props.projectId ?? null,
      status: statusFilter.value || undefined,
    });
    if (gen !== listGen) return;
    data.value = res;
  } catch (e) {
    if (gen !== listGen) return;
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить сбои');
  } finally {
    if (gen === listGen) loading.value = false;
  }
}

async function ensureProjects(): Promise<void> {
  if (props.projectId != null || props.projects?.length || projectOptions.value.length) return;
  if (!api.devIncidents?.projects) return;
  try {
    projectOptions.value = await api.devIncidents.projects();
  } catch {
    // Без списка проектов остаётся выбор после обновления.
  }
}

async function loadDeploymentsFor(projectId: number | null): Promise<void> {
  const gen = ++deployGen;
  deployments.value = [];
  if (!projectId || !api.devIncidents?.deployments) return;
  try {
    const list = await api.devIncidents.deployments(projectId, 25);
    if (gen === deployGen) deployments.value = list;
  } catch {
    if (gen === deployGen) deployments.value = [];
  }
}

async function openCreate(): Promise<void> {
  editingId.value = null;
  editingDeployment.value = null;
  formError.value = '';
  await ensureProjects();
  const defaultProject = props.projectId ?? availableProjects.value[0]?.id ?? null;
  form.projectId = defaultProject != null ? String(defaultProject) : '';
  form.title = '';
  form.severity = 'P1';
  form.status = 'open';
  form.startedAt = toLocalDateTimeInput(new Date().toISOString());
  form.resolvedAt = '';
  form.affected = '';
  form.impact = '';
  form.deploymentId = '';
  form.deployRef = '';
  form.rootCause = '';
  form.lesson = '';
  dialogOpen.value = true;
  if (defaultProject != null) void loadDeploymentsFor(defaultProject);
}

function openEdit(item: DevIncidentItem): void {
  editingId.value = item.id;
  editingDeployment.value = item.deployment;
  formError.value = '';
  form.projectId = String(item.projectId);
  form.title = item.title;
  form.severity = item.severity;
  form.status = item.status;
  form.startedAt = toLocalDateTimeInput(item.startedAt);
  form.resolvedAt = toLocalDateTimeInput(item.resolvedAt);
  form.affected = item.affected;
  form.impact = item.impact;
  form.deploymentId = item.deploymentId != null ? String(item.deploymentId) : '';
  form.deployRef = item.deployRef;
  form.rootCause = item.rootCause;
  form.lesson = item.lesson;
  dialogOpen.value = true;
  void loadDeploymentsFor(item.projectId);
}

watch(() => form.projectId, (next, prev) => {
  if (!dialogOpen.value) return;
  if (editingId.value == null && prev && next !== prev) {
    form.deploymentId = '';
  }
  const pid = Number(next);
  if (Number.isInteger(pid) && pid > 0) void loadDeploymentsFor(pid);
  else deployments.value = [];
});

watch(() => form.status, (next) => {
  if (next === 'open') form.resolvedAt = '';
});

async function submitForm(): Promise<void> {
  if (saving.value) return;
  const title = form.title.trim();
  const projectId = Number(form.projectId);
  if (!title) { formError.value = t('Укажите, что не работало'); return; }
  if (!editingId.value && (!Number.isInteger(projectId) || projectId <= 0)) {
    formError.value = t('Выберите проект');
    return;
  }

  saving.value = true;
  formError.value = '';
  try {
    const startedAt = fromLocalDateTimeInput(form.startedAt) ?? undefined;
    // Для «Починен» с пустым инпутом не шлём null — сервер сам зафиксирует текущее время.
    const parsedResolved = fromLocalDateTimeInput(form.resolvedAt);
    const resolvedAt = form.status === 'open'
      ? null
      : parsedResolved ?? (form.status === 'resolved' ? undefined : null);
    const deploymentId = form.deploymentId ? Number(form.deploymentId) : null;

    if (editingId.value == null) {
      await api.devIncidents.create({
        projectId,
        title,
        severity: form.severity,
        status: form.status,
        startedAt,
        ...(resolvedAt !== undefined ? { resolvedAt } : {}),
        affected: form.affected.trim(),
        impact: form.impact.trim(),
        deploymentId,
        deployRef: form.deployRef.trim(),
        rootCause: form.rootCause.trim(),
        lesson: form.lesson.trim(),
      });
      toast.success(t('Сбой записан'));
    } else {
      await api.devIncidents.update(editingId.value, {
        title,
        severity: form.severity,
        status: form.status,
        startedAt,
        ...(resolvedAt !== undefined ? { resolvedAt } : {}),
        affected: form.affected.trim(),
        impact: form.impact.trim(),
        deploymentId,
        deployRef: form.deployRef.trim(),
        rootCause: form.rootCause.trim(),
        lesson: form.lesson.trim(),
      });
      toast.success(t('Запись о сбое обновлена'));
    }
    dialogOpen.value = false;
    await load();
  } catch (e) {
    formError.value = e instanceof Error ? e.message : t('Не удалось сохранить сбой');
  } finally {
    saving.value = false;
  }
}

async function spawnTask(item: DevIncidentItem, kind: DevIncidentTaskKind): Promise<void> {
  const key = `${item.id}:${kind}`;
  if (spawningKey.value) return;
  spawningKey.value = key;
  try {
    const res = await api.devIncidents.spawnTask(item.id, kind);
    toast.success(kind === 'fix' ? t('Создана задача исправления') : t('Создана задача разбора'));
    if (data.value) {
      data.value = {
        ...data.value,
        items: data.value.items.map((row) => (row.id === item.id ? res.incident : row)),
      };
    }
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось создать задачу'));
  } finally {
    spawningKey.value = null;
  }
}

async function removeIncident(item: DevIncidentItem): Promise<void> {
  if (deletingId.value != null || !api.devIncidents?.remove) return;
  const ok = await confirmAction(t('Удалить запись о сбое «{v0}»?', { v0: item.title }), {
    effect: t('Запись о сбое и её вклад в статистику MTTR будут удалены.'),
    scope: t('Только запись сбоя; связанные задачи исправления и разбора останутся.'),
    undo: t('Отменить удаление нельзя.'),
  }, { confirmLabel: t('Удалить'), destructive: true });
  if (!ok) return;
  deletingId.value = item.id;
  try {
    await api.devIncidents.remove(item.id);
    toast.success(t('Запись о сбое удалена'));
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить сбой'));
  } finally {
    deletingId.value = null;
  }
}

watch([() => props.projectId, statusFilter], () => { void load(); });
onMounted(() => { void load(); });
</script>

<template>
  <ReportBlock :title="t('Сбои на проде')" :hint="t('выкладка, причина, урок и время до починки')" data-test="dev-incidents">
    <div class="space-y-4 px-4 pb-4 pt-3">
      <!-- Сводка и действия -->
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-1.5" role="group" :aria-label="t('Фильтр по статусу сбоя')">
          <Button
            type="button"
            variant="outline"
            size="xs"
            :selected="statusFilter === ''"
            :aria-pressed="statusFilter === ''"
            data-test="incident-filter-all"
            class="h-auto min-h-7 rounded-full px-2.5 text-xs shadow-none motion-safe:active:translate-y-0"
            :class="statusFilter === '' ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
            @click="statusFilter = ''"
          >{{ t('Все') }}</Button>
          <Button
            v-for="st in DEV_INCIDENT_STATUSES"
            :key="st"
            type="button"
            variant="outline"
            size="xs"
            :selected="statusFilter === st"
            :aria-pressed="statusFilter === st"
            :data-test="`incident-filter-${st}`"
            class="h-auto min-h-7 rounded-full px-2.5 text-xs shadow-none motion-safe:active:translate-y-0"
            :class="statusFilter === st ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
            @click="statusFilter = st"
          >{{ devIncidentStatusLabel(st) }}</Button>
        </div>

        <Button
          v-if="data?.canManage"
          type="button"
          size="sm"
          variant="outline"
          class="h-8 gap-1.5 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
          data-test="incident-create-btn"
          @click="openCreate"
        >
          <Plus class="size-3.5" /> {{ t('Записать сбой') }} </Button>
      </div>

      <!-- Метрики для отчёта (#448) -->
      <div
        v-if="data"
        class="grid grid-cols-2 gap-2 sm:grid-cols-4"
        data-test="incidents-summary"
      >
        <div class="rounded-lg border border-border/70 bg-muted/30 px-3 py-2">
          <p class="text-[11px] text-muted-foreground">{{ t('Всего сбоев') }}</p>
          <p class="mt-0.5 text-lg font-semibold tabular-nums">{{ data.summary.total }}</p>
        </div>
        <div class="rounded-lg border border-border/70 bg-muted/30 px-3 py-2">
          <p class="text-[11px] text-muted-foreground">{{ t('Открыты / локализованы') }}</p>
          <p class="mt-0.5 text-lg font-semibold tabular-nums" :class="data.summary.open > 0 ? 'text-destructive' : ''">
            {{ data.summary.open + data.summary.mitigated }}
          </p>
        </div>
        <div class="rounded-lg border border-border/70 bg-muted/30 px-3 py-2">
          <p class="text-[11px] text-muted-foreground">{{ t('Среднее время починки') }}</p>
          <p class="mt-0.5 text-lg font-semibold tabular-nums" data-test="incidents-avg-mttr">
            {{ formatMttrMinutes(data.summary.avgMttrMinutes) }}
          </p>
        </div>
        <div class="rounded-lg border border-border/70 bg-muted/30 px-3 py-2">
          <p class="text-[11px] text-muted-foreground">{{ t('Медиана починки') }}</p>
          <p class="mt-0.5 text-lg font-semibold tabular-nums" data-test="incidents-median-mttr">
            {{ formatMttrMinutes(data.summary.medianMttrMinutes) }}
          </p>
        </div>
      </div>

      <div v-if="loading && !data" class="flex items-center gap-2 py-4 text-xs text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ t('Загрузка сбоев…') }} </div>
      <p v-else-if="error" class="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">{{ error }}</p>
      <p v-else-if="data && !data.items.length" class="text-sm text-muted-foreground"> {{ t('Сбоев на проде за выбранный фильтр не зафиксировано.') }} </p>

      <!-- Карточки сбоев -->
      <ul v-else-if="data" class="space-y-3" data-test="incidents-list">
        <li
          v-for="item in data.items"
          :key="item.id"
          data-test="incident-card"
          class="space-y-2 rounded-lg border border-border/80 bg-card p-3 text-sm"
        >
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="min-w-0 space-y-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <DevTag small :tone="severityTone(item.severity)">{{ item.severity }}</DevTag>
                <DevTag small :tone="statusTone(item.status)">{{ devIncidentStatusLabel(item.status) }}</DevTag>
                <span v-if="projectId == null" class="text-xs text-muted-foreground">{{ item.projectName }}</span>
                <span class="text-xs text-muted-foreground">
                  {{ formatDateTime(item.startedAt) }}
                  <template v-if="item.durationMinutes != null"> {{ t('· починили за') }} {{ formatMttrMinutes(item.durationMinutes) }}</template>
                </span>
              </div>
              <p class="font-medium text-foreground">{{ item.title }}</p>
            </div>
            <div v-if="data.canManage || item.canDelete" class="flex items-center gap-1">
              <Button
                v-if="data.canManage"
                type="button"
                size="sm"
                variant="ghost"
                class="h-7 px-2 text-xs"
                data-test="incident-edit-btn"
                @click="openEdit(item)"
              >{{ t('Изменить') }}</Button>
              <Button
                v-if="item.canDelete"
                type="button"
                size="icon-xs"
                variant="ghost"
                class="h-7 w-auto px-1.5 text-xs text-muted-foreground hover:text-destructive [&_svg:not(.v5b-glass-icon)]:size-3.5"
                data-test="incident-delete-btn"
                :aria-label="t('Удалить сбой')"
                :disabled="deletingId === item.id"
                @click="removeIncident(item)"
              ><Trash2 class="size-3.5" /></Button>
            </div>
          </div>

          <div class="grid gap-1.5 text-xs text-muted-foreground">
            <p v-if="item.deployment || item.deployRef">
              <span class="font-medium text-foreground">{{ t('Выкладка:') }}</span>
              <span v-if="item.deployment">
                {{ item.deployment.repoName }} · {{ item.deployment.environment }}
                <template v-if="item.deployment.ref"> ({{ item.deployment.ref }})</template>
                · <code class="font-mono">{{ item.deployment.sha.slice(0, 7) }}</code>
              </span>
              <span v-if="item.deployment && item.deployRef"> · </span>
              <span v-if="item.deployRef">{{ item.deployRef }}</span>
            </p>
            <p v-if="item.affected">
              <span class="font-medium text-foreground">{{ t('Кого задело:') }}</span> {{ item.affected }}
            </p>
            <p v-if="item.impact">
              <span class="font-medium text-foreground">{{ t('Что не работало:') }}</span> {{ item.impact }}
            </p>
            <p v-if="item.rootCause">
              <span class="font-medium text-foreground">{{ t('Причина:') }}</span> {{ item.rootCause }}
            </p>
            <p v-if="item.lesson" class="rounded-md bg-muted/50 px-2.5 py-1.5 text-foreground">
              <span class="font-medium">{{ t('Вывод / урок:') }}</span> {{ item.lesson }}
            </p>
          </div>

          <!-- Связанные задачи исправления и разбора -->
          <div class="flex flex-wrap items-center gap-2 pt-1 text-xs">
            <Button
              v-if="item.fixTask"
              type="button"
              variant="secondary"
              size="xs"
              data-test="incident-fix-link"
              class="h-auto min-h-6 max-w-full gap-1 whitespace-normal rounded-md bg-muted/40 px-2 py-0.5 text-left text-xs font-normal text-foreground hover:border-primary/50 hover:text-primary [&_svg:not(.v5b-glass-icon)]:size-3"
              @click="emit('open-record', item.fixTask.id)"
            >
              <Wrench class="size-3 shrink-0" />
              <span>{{ t('Исправление:') }} {{ item.fixTask.key }} · {{ item.fixTask.title }}</span>
              <ExternalLink class="size-3 shrink-0 opacity-60" />
            </Button>
            <Button
              v-else-if="data.canManage"
              type="button"
              size="sm"
              variant="outline"
              class="h-6 gap-1 px-2 text-xs [&_svg:not(.v5b-glass-icon)]:size-3"
              data-test="incident-spawn-fix"
              :disabled="spawningKey === `${item.id}:fix`"
              @click="spawnTask(item, 'fix')"
            >
              <Loader2 v-if="spawningKey === `${item.id}:fix`" class="size-3 animate-spin" />
              <Plus v-else class="size-3" /> {{ t('Задача исправления') }} </Button>

            <Button
              v-if="item.postmortemTask"
              type="button"
              variant="secondary"
              size="xs"
              data-test="incident-postmortem-link"
              class="h-auto min-h-6 max-w-full gap-1 whitespace-normal rounded-md bg-muted/40 px-2 py-0.5 text-left text-xs font-normal text-foreground hover:border-primary/50 hover:text-primary [&_svg:not(.v5b-glass-icon)]:size-3"
              @click="emit('open-record', item.postmortemTask.id)"
            >
              <AlertTriangle class="size-3 shrink-0" />
              <span>{{ t('Разбор:') }} {{ item.postmortemTask.key }} · {{ item.postmortemTask.title }}</span>
              <ExternalLink class="size-3 shrink-0 opacity-60" />
            </Button>
            <Button
              v-else-if="data.canManage"
              type="button"
              size="sm"
              variant="outline"
              class="h-6 gap-1 px-2 text-xs [&_svg:not(.v5b-glass-icon)]:size-3"
              data-test="incident-spawn-postmortem"
              :disabled="spawningKey === `${item.id}:postmortem`"
              @click="spawnTask(item, 'postmortem')"
            >
              <Loader2 v-if="spawningKey === `${item.id}:postmortem`" class="size-3 animate-spin" />
              <Plus v-else class="size-3" /> {{ t('Задача разбора') }} </Button>
          </div>
        </li>
      </ul>
    </div>

    <Dialog v-model:open="dialogOpen">
      <DialogContent class="max-h-[90vh] overflow-y-auto sm:max-w-lg" :description="t('Запись о сбое на проде')">
        <DialogHeader>
          <DialogTitle>{{ editingId == null ? t('Записать сбой на проде') : t('Редактировать сбой') }}</DialogTitle>
        </DialogHeader>

        <form class="space-y-3 text-sm" @submit.prevent="submitForm">
          <p v-if="formError" role="alert" class="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">{{ formError }}</p>

          <div v-if="editingId == null && projectId == null" class="space-y-1">
            <label class="text-xs font-medium text-muted-foreground" for="incident-project">{{ t('Проект') }}</label>
            <select
              id="incident-project"
              v-model="form.projectId"
              class="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm"
            >
              <option value="">{{ t('Выберите проект…') }}</option>
              <option v-for="p in availableProjects" :key="p.id" :value="String(p.id)">{{ p.name }}</option>
            </select>
          </div>

          <div class="space-y-1">
            <label class="text-xs font-medium text-muted-foreground" for="incident-title">{{ t('Что не работало *') }}</label>
            <Input id="incident-title" v-model="form.title" data-test="incident-title-input" :placeholder="t('Например: 502 при открытии списка счетов')" />
          </div>

          <div class="grid grid-cols-2 gap-2">
            <div class="space-y-1">
              <label class="text-xs font-medium text-muted-foreground" for="incident-severity">{{ t('Серьёзность') }}</label>
              <select id="incident-severity" v-model="form.severity" class="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm">
                <option v-for="s in DEV_INCIDENT_SEVERITIES" :key="s" :value="s">{{ s }}</option>
              </select>
            </div>
            <div class="space-y-1">
              <label class="text-xs font-medium text-muted-foreground" for="incident-status">{{ t('Статус') }}</label>
              <select id="incident-status" v-model="form.status" data-test="incident-status-select" class="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm">
                <option v-for="st in DEV_INCIDENT_STATUSES" :key="st" :value="st">{{ devIncidentStatusLabel(st) }}</option>
              </select>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <div class="space-y-1">
              <label class="text-xs font-medium text-muted-foreground" for="incident-started">{{ t('Начало сбоя') }}</label>
              <input id="incident-started" v-model="form.startedAt" type="datetime-local" class="h-9 w-full rounded-md border border-input bg-background px-2 text-xs" />
            </div>
            <div class="space-y-1">
              <label class="text-xs font-medium text-muted-foreground" for="incident-resolved">{{ t('Починено в') }}</label>
              <input id="incident-resolved" v-model="form.resolvedAt" type="datetime-local" :disabled="form.status === 'open'" class="h-9 w-full rounded-md border border-input bg-background px-2 text-xs disabled:opacity-50" />
            </div>
          </div>

          <div class="space-y-1">
            <label class="text-xs font-medium text-muted-foreground" for="incident-affected">{{ t('Кого задело') }}</label>
            <Input id="incident-affected" v-model="form.affected" :placeholder="t('Все клиенты / отдел продаж / только мобильная версия')" />
          </div>

          <div class="space-y-1">
            <label class="text-xs font-medium text-muted-foreground" for="incident-impact">{{ t('Симптомы и масштаб') }}</label>
            <Textarea id="incident-impact" v-model="form.impact" rows="2" :placeholder="t('Что именно не открывалось или работало с ошибкой')" />
          </div>

          <div class="grid gap-2 sm:grid-cols-2">
            <div class="space-y-1">
              <label class="text-xs font-medium text-muted-foreground" for="incident-deployment">{{ t('Выкладка GitLab') }}</label>
              <select id="incident-deployment" v-model="form.deploymentId" class="h-9 w-full rounded-md border border-input bg-background px-2 text-xs">
                <option value="">{{ t('Не выбрана') }}</option>
                <option v-for="d in deploymentOptions" :key="d.id" :value="String(d.id)">
                  {{ d.repoName }} · {{ d.environment }} · {{ d.sha.slice(0, 7) }} ({{ formatDateTime(d.deployedAt) }})
                </option>
              </select>
            </div>
            <div class="space-y-1">
              <label class="text-xs font-medium text-muted-foreground" for="incident-deploy-ref">{{ t('Тег / релиз вручную') }}</label>
              <Input id="incident-deploy-ref" v-model="form.deployRef" :placeholder="t('v0.14.0 или ссылка на релиз')" />
            </div>
          </div>

          <div class="space-y-1">
            <label class="text-xs font-medium text-muted-foreground" for="incident-root-cause">{{ t('Причина') }}</label>
            <Textarea id="incident-root-cause" v-model="form.rootCause" rows="2" :placeholder="t('Почему это произошло')" />
          </div>

          <div class="space-y-1">
            <label class="text-xs font-medium text-muted-foreground" for="incident-lesson">{{ t('Вывод / урок') }}</label>
            <Textarea id="incident-lesson" v-model="form.lesson" rows="2" :placeholder="t('Что поменяли в тестах, выкладке или мониторинге, чтобы не повторилось')" />
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" size="default" @click="dialogOpen = false">{{ t('Отмена') }}</Button>
            <Button type="submit" variant="default" size="default" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" :disabled="saving" data-test="incident-submit-btn">
              <Loader2 v-if="saving" class="mr-1.5 size-3.5 animate-spin" /> {{ t('Сохранить') }} </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </ReportBlock>
</template>
