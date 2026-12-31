<script setup lang="ts">
// Экран «Прогон агента» (GitLab #382, Figma 422:1813):
// список находок агента (ждут разбора / разобраны) с пачечным и поштучным приёмом/отклонением
// и правой панелью «Итог прогона» (что проверял, качество, расход и совет «Что поправить у агента»).
import { computed, ref, watch } from 'vue';
import { REJECT_REASONS, type RejectReasonKey } from '@avateam/shared';
import { api, type AcceptIntakePayload, type Board } from '../api';
import type { AgentRunDetail, AgentRunFinding } from '../api/dev-agent-runs';
import { toast } from '@/components/ui/sonner';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ArrowLeft, Bot, Check, ExternalLink, ListFilter, Loader2, RefreshCw } from '@/components/icons';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import { intakeBoards } from './board-prefs-store';
import { severityTone, typeMark } from './dev-tones';
import { backlogColumnId, suggestBoard } from './intake-rows';
import { t } from '@/i18n';

const props = defineProps<{
  runId: number;
  boards?: readonly Board[];
}>();

const emit = defineEmits<{
  back: [];
  'open-record': [id: number];
  'open-run': [runId: number];
  'open-settings': [projectId: number];
  changed: [];
}>();

type RunFilter = 'all' | 'pending' | 'accepted' | 'rejected' | 'merged';

const run = ref<AgentRunDetail | null>(null);
const loading = ref(true);
const error = ref('');
const filter = ref<RunFilter>('all');
const busyRecordId = ref<number | null>(null);
const bulkBusy = ref(false);
const repeating = ref(false);
const scopeRef = ref<HTMLElement | null>(null);
const bulkRejectOpen = ref(false);
const bulkRejectKey = ref<RejectReasonKey>('by_design');
const bulkRejectNote = ref('');
const rejectReasonOptions = computed(() => REJECT_REASONS.map((r) => ({ value: r.key, label: t(r.label) })));

let loadSeq = 0;
async function load(): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.devAgentRuns.get(props.runId);
    if (seq === loadSeq) run.value = res.run;
  } catch (e) {
    if (seq === loadSeq) error.value = e instanceof Error ? e.message : t('Не удалось загрузить прогон агента');
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

watch(() => props.runId, () => {
  run.value = null;
  filter.value = 'all';
  bulkRejectOpen.value = false;
  void load();
}, { immediate: true });

const filtered = computed<AgentRunFinding[]>(() => {
  const list = run.value?.findings ?? [];
  if (filter.value === 'all') return list;
  return list.filter((f) => f.verdict === filter.value);
});
const pendingItems = computed(() => filtered.value.filter((f) => f.verdict === 'pending'));
const triagedItems = computed(() => filtered.value.filter((f) => f.verdict !== 'pending'));

const filterChips = computed(() => {
  const c = run.value?.counts ?? { total: 0, pending: 0, accepted: 0, rejected: 0, merged: 0 };
  return [
    { key: 'all' as const, label: t('Все · {v0}', { v0: c.total }) },
    { key: 'pending' as const, label: t('Ждут разбора · {v0}', { v0: c.pending }) },
    { key: 'accepted' as const, label: t('Приняты · {v0}', { v0: c.accepted }) },
    { key: 'rejected' as const, label: t('Отклонены · {v0}', { v0: c.rejected }) },
    { key: 'merged' as const, label: t('Склеены · {v0}', { v0: c.merged }) },
  ];
});

function formatRunDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}.${mm}, ${hh}:${min}`;
}

function formatDuration(sec: number | null): string {
  if (sec == null || sec <= 0) return '';
  if (sec < 60) return t('{v0} сек', { v0: sec });
  const mins = Math.round(sec / 60);
  return t('{v0} мин', { v0: mins });
}

function formatTokens(tokens: number): string {
  if (tokens <= 0) return '—';
  if (tokens >= 1000) return t('{v0} тыс. токенов', { v0: Math.round(tokens / 1000) });
  return t('{v0} токенов', { v0: tokens });
}

const headerSubtitle = computed(() => {
  if (!run.value) return '';
  const parts: string[] = [];
  if (run.value.projectName) parts.push(run.value.projectName);
  if (run.value.versionLabel) parts.push(run.value.versionLabel);
  if (run.value.screensChecked > 0) {
    const dur = formatDuration(run.value.durationSec);
    const durSuffix = dur ? t(' за {v0}', { v0: dur }) : '';
    parts.push(t('проверено {v0} экранов{v1}', { v0: run.value.screensChecked, v1: durSuffix }));
  }
  parts.push(t('найдено {v0} задач', { v0: run.value.counts.total }));
  return parts.join(' · ');
});

const timeRangeText = computed(() => {
  if (!run.value) return '';
  const start = formatRunDate(run.value.startedAt);
  if (!run.value.finishedAt) return start;
  const end = new Date(run.value.finishedAt);
  if (Number.isNaN(end.getTime())) return start;
  const hh = String(end.getHours()).padStart(2, '0');
  const min = String(end.getMinutes()).padStart(2, '0');
  return `${start}–${hh}:${min}`;
});

const safeRecordingUrl = computed(() => {
  const raw = run.value?.recordingUrl;
  return raw && /^https?:\/\//i.test(raw) ? raw : null;
});

function findingStepText(f: AgentRunFinding): string {
  const parts = [run.value?.agentName || t('QA-агент')];
  if (f.stepNumber != null) {
    const total = run.value?.screensChecked ? t(' из {v0}', { v0: run.value.screensChecked }) : '';
    parts.push(t('шаг {v0}{v1}', { v0: f.stepNumber, v1: total }));
  }
  if (f.verdict === 'pending') parts.push(t('ждёт разбора'));
  else if (f.triagedByName) parts.push(t('разобрал {v0}', { v0: f.triagedByName }));
  return parts.join(' · ');
}

function verdictBadge(f: AgentRunFinding): { label: string; tone: 'success' | 'info' | 'neutral' } {
  if (f.verdict === 'accepted') {
    return { label: t('Принята → {v0}{v1}', { v0: f.key, v1: f.inBacklog ? t(' в бэклоге') : '' }), tone: 'success' };
  }
  if (f.verdict === 'merged') {
    return { label: f.duplicateOfKey ? t('Склеена с {v0}', { v0: f.duplicateOfKey }) : t('Склеена с дублем'), tone: 'info' };
  }
  return { label: t('Отклонена: {v0}', { v0: f.rejectLabel || f.rejectReason || t('без причины') }), tone: 'neutral' };
}

const fetchedBoards = ref<Board[] | null>(null);

function pickDefaultBoard(projectId: number | null, source: readonly Board[]): Board | null {
  const openBoards = source.filter((b) => !b.closedAt);
  if (!openBoards.length) return null;
  const suggested = suggestBoard(projectId, openBoards, intakeBoards.value).board;
  if (suggested) return suggested;
  if (projectId == null) return null;
  const own = openBoards.filter((b) => b.projectId === projectId);
  if (!own.length) return null;
  return own.find((b) => b.kind === 'standard' && b.columns.some((c) => c.stage === 'backlog'))
    ?? own.find((b) => b.columns.some((c) => c.stage === 'backlog'))
    ?? own.find((b) => b.kind === 'standard')
    ?? own[0]
    ?? null;
}

async function resolveAcceptPlacement(projectId: number | null): Promise<AcceptIntakePayload> {
  const provided = props.boards ?? [];
  let board = pickDefaultBoard(projectId, provided);
  if (!board && projectId != null && typeof api.boards?.list === 'function') {
    if (fetchedBoards.value === null) {
      try {
        fetchedBoards.value = await api.boards.list();
      } catch {
        fetchedBoards.value = [];
      }
    }
    board = pickDefaultBoard(projectId, fetchedBoards.value);
  }
  if (!board) return {};
  const columnId = backlogColumnId(board);
  return columnId != null ? { boardId: board.id, columnId } : { boardId: board.id };
}

async function acceptOne(f: AgentRunFinding): Promise<void> {
  if (loading.value || busyRecordId.value != null || bulkBusy.value) return;
  busyRecordId.value = f.recordId;
  try {
    const placement = await resolveAcceptPlacement(run.value?.projectId ?? null);
    await api.devIntake.accept(f.recordId, placement);
    toast.success(t('Задача {v0} принята', { v0: f.key }));
    emit('changed');
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось принять задачу'));
  } finally {
    busyRecordId.value = null;
  }
}

async function acceptAllPending(): Promise<void> {
  if (loading.value || bulkBusy.value || !pendingItems.value.length) return;
  bulkBusy.value = true;
  let ok = 0;
  let failed = 0;
  const targets = [...pendingItems.value];
  try {
    const placement = await resolveAcceptPlacement(run.value?.projectId ?? null);
    for (const f of targets) {
      try {
        await api.devIntake.accept(f.recordId, placement);
        ok += 1;
      } catch {
        failed += 1;
      }
    }
    if (ok > 0) emit('changed');
    if (ok > 0 && failed === 0) toast.success(t('Принято задач: {v0}', { v0: ok }));
    else if (ok > 0 && failed > 0) toast.error(t('Принято {v0}, не удалось принять {v1}', { v0: ok, v1: failed }));
    else toast.error(t('Не удалось принять находки'));
    await load();
  } finally {
    bulkBusy.value = false;
  }
}

function openRejectAllDialog(): void {
  if (loading.value || bulkBusy.value || !pendingItems.value.length) return;
  bulkRejectKey.value = 'by_design';
  bulkRejectNote.value = '';
  bulkRejectOpen.value = true;
}

async function rejectAllPending(): Promise<void> {
  if (loading.value || bulkBusy.value || !pendingItems.value.length) return;
  bulkBusy.value = true;
  let ok = 0;
  let failed = 0;
  const note = bulkRejectNote.value.trim() || undefined;
  const targets = [...pendingItems.value];
  try {
    for (const f of targets) {
      try {
        await api.devIntake.reject(f.recordId, {
          reasonKey: bulkRejectKey.value,
          ...(note ? { note } : {}),
          closeGitlab: true,
          notifyAuthor: true,
        });
        ok += 1;
      } catch {
        failed += 1;
      }
    }
    bulkRejectOpen.value = false;
    if (ok > 0) emit('changed');
    if (ok > 0 && failed === 0) toast.success(t('Отклонено задач: {v0}', { v0: ok }));
    else if (ok > 0 && failed > 0) toast.error(t('Отклонено {v0}, не удалось отклонить {v1}', { v0: ok, v1: failed }));
    else toast.error(t('Не удалось отклонить находки'));
    await load();
  } finally {
    bulkBusy.value = false;
  }
}

async function repeatRun(): Promise<void> {
  if (loading.value || !run.value || repeating.value) return;
  repeating.value = true;
  try {
    const created = await api.devAgentRuns.create({
      projectId: run.value.projectId,
      agentUserId: run.value.agentUserId,
      title: t('Повторный прогон: {v0}', { v0: run.value.title }).slice(0, 240),
      versionLabel: run.value.versionLabel,
      scopeSummary: run.value.scopeSummary,
      status: 'running',
    });
    toast.success(t('Создан новый прогон агента'));
    emit('open-run', created.id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось запустить повторный прогон'));
  } finally {
    repeating.value = false;
  }
}

function focusScope(): void {
  scopeRef.value?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-6 xl:flex-row xl:items-start xl:gap-6" data-test="dev-agent-run-view">
    <div v-if="loading && !run" class="flex items-center gap-2 py-8 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" /> {{ t('Загружаем прогон агента…') }} </div>

    <Banner v-else-if="error" tone="danger" class="flex-1">
      {{ error }}
      <template #actions>
        <Button type="button" size="sm" variant="destructive-soft" @click="load">{{ t('Повторить') }}</Button>
        <Button type="button" size="sm" variant="ghost" @click="emit('back')">{{ t('К разбору') }}</Button>
      </template>
    </Banner>

    <template v-else-if="run">
      <!-- Левая колонка: список находок прогона -->
      <div class="flex min-w-0 flex-1 flex-col gap-4">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0 flex-1">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="mb-1 h-auto gap-1 border-0 rounded p-0 text-xs font-normal text-muted-foreground hover:bg-transparent hover:text-foreground active:bg-transparent motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
              data-test="agent-run-back"
              @click="emit('back')"
            >
              <ArrowLeft class="size-3.5" /> {{ t('Назад к разбору') }} </Button>
            <h2 class="text-2xl font-semibold tracking-tight text-foreground">
              {{ run.title }} · {{ formatRunDate(run.startedAt) }}
            </h2>
            <p class="mt-0.5 text-sm text-muted-foreground">{{ headerSubtitle }}</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="ghost" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" @click="focusScope">
              <ListFilter class="size-3.5" /> {{ t('Что проверял') }} </Button>
            <Button type="button" size="sm" variant="default" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" :disabled="repeating" data-test="agent-run-repeat" @click="repeatRun">
              <RefreshCw class="size-3.5" :class="repeating ? 'animate-spin' : ''" /> {{ t('Повторить прогон') }} </Button>
          </div>
        </div>

        <!-- Фильтры -->
        <div class="flex flex-wrap items-center gap-2" role="group" :aria-label="t('Фильтр находок прогона')">
          <Button
            v-for="chip in filterChips"
            :key="chip.key"
            type="button"
            variant="outline"
            size="xs"
            :selected="filter === chip.key"
            :aria-pressed="filter === chip.key"
            :data-test="`agent-run-filter-${chip.key}`"
            class="h-auto rounded-full px-2.5 py-0.5 text-sm font-normal shadow-none motion-safe:active:translate-y-0"
            @click="filter = chip.key"
          >{{ chip.label }}</Button>
        </div>

        <!-- Карточка со строками -->
        <div class="overflow-hidden rounded-xl border border-border bg-card">
          <template v-if="pendingItems.length">
            <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2">
              <span class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {{ t('Ждут разбора ·') }} {{ pendingItems.length }}
              </span>
              <div class="flex items-center gap-2">
                <span class="text-xs text-muted-foreground max-sm:hidden">{{ t('разберите пачкой или по одной') }}</span>
                <Button type="button" size="sm" variant="ghost" class="h-7 px-2 text-xs" :disabled="bulkBusy" data-test="agent-run-accept-all" @click="acceptAllPending"> {{ t('Принять все') }} </Button>
                <Button type="button" size="sm" variant="ghost" class="h-7 px-2 text-xs" :disabled="bulkBusy" data-test="agent-run-reject-all" @click="openRejectAllDialog"> {{ t('Отклонить все') }} </Button>
              </div>
            </div>
            <div
              v-for="f in pendingItems"
              :key="f.recordId"
              :data-test="`agent-run-finding-${f.recordId}`"
              class="flex items-center gap-3 border-b border-border px-4 py-3 text-sm"
            >
              <div class="flex size-8 shrink-0 items-center justify-center rounded-md bg-[var(--color-ai-subtle)] text-[var(--color-ai-text)]">
                <Bot class="size-4" aria-hidden="true" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="text-xs text-muted-foreground">{{ findingStepText(f) }}</div>
                <Button
                  type="button"
                  variant="link"
                  size="default"
                  class="mt-0.5 block h-auto max-w-full whitespace-normal break-words rounded border-0 p-0 text-left text-sm font-medium text-foreground"
                  @click="emit('open-record', f.recordId)"
                >{{ f.title }}</Button>
                <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <DevTag v-if="typeMark(f.labels)" :tone="typeMark(f.labels)!.tone" small>{{ typeMark(f.labels)!.label }}</DevTag>
                  <DevTag v-if="f.severity" :tone="severityTone(f.severity).tone" :dot="severityTone(f.severity).dot" small>{{ f.severity }}</DevTag>
                  <DevTag v-if="f.area" small>{{ f.area }}</DevTag>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                class="h-7 shrink-0 px-2.5 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :disabled="busyRecordId !== null || bulkBusy"
                :data-test="`agent-run-accept-${f.recordId}`"
                @click="acceptOne(f)"
              >
                <Check class="size-3.5" /> {{ t('Принять') }} </Button>
            </div>
          </template>

          <template v-if="triagedItems.length">
            <div class="border-b border-border bg-muted/40 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {{ t('Разобраны ·') }} {{ triagedItems.length }}
            </div>
            <div
              v-for="f in triagedItems"
              :key="f.recordId"
              :data-test="`agent-run-finding-${f.recordId}`"
              class="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 text-sm last:border-b-0"
            >
              <div class="flex size-8 shrink-0 items-center justify-center rounded-md bg-[var(--color-ai-subtle)] text-[var(--color-ai-text)]">
                <Bot class="size-4" aria-hidden="true" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="text-xs text-muted-foreground">{{ findingStepText(f) }}</div>
                <Button
                  type="button"
                  variant="link"
                  size="default"
                  class="mt-0.5 block h-auto max-w-full whitespace-normal break-words rounded border-0 p-0 text-left text-sm font-medium text-foreground"
                  @click="emit('open-record', f.recordId)"
                >{{ f.title }}</Button>
                <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <DevTag v-if="typeMark(f.labels)" :tone="typeMark(f.labels)!.tone" small>{{ typeMark(f.labels)!.label }}</DevTag>
                  <DevTag v-if="f.severity" :tone="severityTone(f.severity).tone" :dot="severityTone(f.severity).dot" small>{{ f.severity }}</DevTag>
                  <DevTag v-if="f.area" small>{{ f.area }}</DevTag>
                </div>
              </div>
              <DevTag :tone="verdictBadge(f).tone" small>{{ verdictBadge(f).label }}</DevTag>
            </div>
          </template>

          <p v-if="!pendingItems.length && !triagedItems.length" class="px-4 py-8 text-center text-sm text-muted-foreground"> {{ t('По выбранному фильтру находок нет.') }} </p>
        </div>

        <p class="text-xs text-muted-foreground"> {{ t('Прогон создаёт агент в начале тестирования. Все его задачи попадают в «Разбор» проекта и разбираются человеком.') }} </p>
      </div>

      <!-- Правая колонка: Итог прогона -->
      <aside class="flex w-full shrink-0 flex-col gap-4 rounded-xl border border-border bg-card p-5 shadow-xs xl:w-[26rem]" data-test="agent-run-summary">
        <div class="text-xs text-muted-foreground">
          {{ run.agentName }}<template v-if="run.initiatorName"> {{ t('· запустил') }} {{ run.initiatorName }}</template> · {{ timeRangeText }}
        </div>
        <h3 class="text-xl font-semibold tracking-tight text-foreground"> {{ t('Найдено') }} {{ run.counts.total }} {{ t('задач, принято') }} {{ run.counts.accepted }}
        </h3>
        <div class="flex flex-wrap gap-1.5">
          <DevTag tone="success" small>{{ t('Принято') }} {{ run.counts.accepted }}</DevTag>
          <DevTag tone="neutral" small>{{ t('Отклонено') }} {{ run.counts.rejected }}</DevTag>
          <DevTag v-if="run.counts.pending > 0" tone="warning" small>{{ t('Ждут') }} {{ run.counts.pending }}</DevTag>
        </div>

        <!-- Что проверял -->
        <section ref="scopeRef" class="flex flex-col gap-2">
          <div class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{{ t('Что проверял') }}</div>
          <div class="flex items-start gap-3">
            <a
              v-if="safeRecordingUrl"
              :href="safeRecordingUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="flex h-16 w-24 shrink-0 flex-col items-center justify-center gap-1 rounded-md border border-border bg-muted/40 px-2 text-center text-xs text-primary hover:bg-muted"
            >
              <ExternalLink class="size-3.5" />
              <span>{{ t('запись') }}</span>
            </a>
            <div v-else class="flex h-16 w-24 shrink-0 items-center justify-center rounded-md border border-border bg-muted/40 px-2 text-center text-xs text-muted-foreground"> {{ t('запись прогона') }} </div>
            <div class="min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground">
              <p v-if="run.scopeSummary">{{ run.scopeSummary }}</p>
              <p class="mt-0.5">
                {{ [
                  run.screensChecked ? t('{v0} экранов', { v0: run.screensChecked }) : '',
                  run.actionsCount ? t('{v0} действий', { v0: run.actionsCount }) : '',
                  formatDuration(run.durationSec),
                ].filter(Boolean).join(', ') || t('Параметры охвата не переданы') }}
              </p>
            </div>
          </div>
        </section>

        <!-- Качество прогона -->
        <section class="flex flex-col gap-2">
          <div class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{{ t('Качество прогона') }}</div>
          <dl class="space-y-2 text-sm">
            <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
              <dt class="text-muted-foreground">{{ t('Принято') }}</dt>
              <dd class="text-foreground">
                {{ run.quality.accepted }} {{ t('из') }} {{ run.quality.total }}<template v-if="run.quality.acceptancePct != null"> · {{ run.quality.acceptancePct }} %</template>
              </dd>
            </div>
            <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
              <dt class="text-muted-foreground">{{ t('Дубли') }}</dt>
              <dd class="text-foreground">
                {{ run.quality.merged }} {{ t('склеено') }}<template v-if="run.duplicatesSkipped > 0"> {{ t('· ещё') }} {{ run.duplicatesSkipped }} {{ t('агент отсеял сам') }}</template>
              </dd>
            </div>
            <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
              <dt class="text-muted-foreground">{{ t('Отклонено') }}</dt>
              <dd class="text-foreground">
                {{ run.quality.rejected }}<template v-if="run.quality.rejectionReasons.length">: {{ run.quality.rejectionReasons.map((r) => `${r.label} — ${r.count}`).join(', ') }}</template>
              </dd>
            </div>
            <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
              <dt class="text-muted-foreground">{{ t('Расход') }}</dt>
              <dd class="text-foreground">
                {{ [formatTokens(run.tokensUsed), formatDuration(run.durationSec)].filter(Boolean).join(' · ') }}
              </dd>
            </div>
          </dl>
        </section>

        <!-- Что поправить у агента -->
        <section v-if="run.quality.advice" class="flex flex-col gap-1.5" data-test="agent-run-advice">
          <div class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{{ t('Что поправить у агента') }}</div>
          <div class="rounded-lg bg-status-warning-bg p-3 text-xs">
            <p class="font-medium text-status-warning-fg">{{ run.quality.advice.title }}</p>
            <p class="mt-1 text-muted-foreground">{{ run.quality.advice.body }}</p>
          </div>
        </section>

        <div class="flex flex-wrap gap-2">
          <Button v-if="run.counts.pending > 0" type="button" variant="default" size="sm" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" @click="filter = 'pending'">
            <Check class="size-3.5" /> {{ t('Разобрать оставшиеся') }} {{ run.counts.pending }}
          </Button>
          <Button
            v-if="run.projectId != null"
            type="button"
            size="sm"
            variant="outline"
            @click="emit('open-settings', run.projectId)"
          >{{ t('Настроить агента') }}</Button>
        </div>

        <p class="text-xs text-muted-foreground"> {{ t('Прогон хранит всё, что агент нашёл за один запуск.') }} </p>
      </aside>
    </template>

    <Dialog v-model:open="bulkRejectOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ t('Отклонить оставшиеся находки (') }}{{ pendingItems.length }})</DialogTitle>
          <DialogDescription>{{ t('Выберите причину — она попадёт в статистику качества прогона и советы по настройке агента.') }}</DialogDescription>
        </DialogHeader>
        <form class="flex flex-col gap-3" @submit.prevent="rejectAllPending">
          <div class="flex flex-col gap-1">
            <label class="text-xs font-medium text-muted-foreground">{{ t('Причина отклонения') }}</label>
            <DevSelect v-model="bulkRejectKey" :options="rejectReasonOptions" :aria-label="t('Причина отклонения')" />
          </div>
          <div class="flex flex-col gap-1">
            <label class="text-xs font-medium text-muted-foreground">{{ t('Пояснение (по желанию)') }}</label>
            <Input v-model="bulkRejectNote" maxlength="300" :placeholder="t('Например: уже исправлено в текущем релизе')" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="default" :disabled="bulkBusy" @click="bulkRejectOpen = false">{{ t('Отмена') }}</Button>
            <Button type="submit" variant="destructive" size="default" :disabled="bulkBusy" data-test="agent-run-reject-confirm">
              {{ bulkBusy ? t('Отклоняем…') : t('Отклонить ({v0})', { v0: pendingItems.length }) }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </div>
</template>
