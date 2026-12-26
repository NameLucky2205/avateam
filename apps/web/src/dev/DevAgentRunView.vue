<script setup lang="ts">
// Экран «Прогон агента» (GitLab #382, Figma 422:1813):
// список находок агента (ждут разбора / разобраны) с пачечным и поштучным приёмом/отклонением
// и правой панелью «Итог прогона» (что проверял, качество, расход и совет «Что поправить у агента»).
import { computed, ref, watch } from 'vue';
import { REJECT_REASONS, type RejectReasonKey } from '@avateam/shared';
import { api } from '../api';
import type { AgentRunDetail, AgentRunFinding } from '../api/dev-agent-runs';
import { toast } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { AlertTriangle, ArrowLeft, Bot, Check, ExternalLink, ListFilter, Loader2, RefreshCw } from '@/components/icons';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import { severityTone, typeMark } from './dev-tones';

const props = defineProps<{
  runId: number;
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
const rejectReasonOptions = REJECT_REASONS.map((r) => ({ value: r.key, label: r.label }));

let loadSeq = 0;
async function load(): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.devAgentRuns.get(props.runId);
    if (seq === loadSeq) run.value = res.run;
  } catch (e) {
    if (seq === loadSeq) error.value = e instanceof Error ? e.message : 'Не удалось загрузить прогон агента';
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
    { key: 'all' as const, label: `Все · ${c.total}` },
    { key: 'pending' as const, label: `Ждут разбора · ${c.pending}` },
    { key: 'accepted' as const, label: `Приняты · ${c.accepted}` },
    { key: 'rejected' as const, label: `Отклонены · ${c.rejected}` },
    { key: 'merged' as const, label: `Склеены · ${c.merged}` },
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
  if (sec < 60) return `${sec} сек`;
  const mins = Math.round(sec / 60);
  return `${mins} мин`;
}

function formatTokens(tokens: number): string {
  if (tokens <= 0) return '—';
  if (tokens >= 1000) return `${Math.round(tokens / 1000)} тыс. токенов`;
  return `${tokens} токенов`;
}

const headerSubtitle = computed(() => {
  if (!run.value) return '';
  const parts: string[] = [];
  if (run.value.projectName) parts.push(run.value.projectName);
  if (run.value.versionLabel) parts.push(run.value.versionLabel);
  if (run.value.screensChecked > 0) {
    const dur = formatDuration(run.value.durationSec);
    parts.push(`проверено ${run.value.screensChecked} экранов${dur ? ` за ${dur}` : ''}`);
  }
  parts.push(`найдено ${run.value.counts.total} задач`);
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
  const parts = [run.value?.agentName || 'QA-агент'];
  if (f.stepNumber != null) {
    const total = run.value?.screensChecked ? ` из ${run.value.screensChecked}` : '';
    parts.push(`шаг ${f.stepNumber}${total}`);
  }
  if (f.verdict === 'pending') parts.push('ждёт разбора');
  else if (f.triagedByName) parts.push(`разобрал ${f.triagedByName}`);
  return parts.join(' · ');
}

function verdictBadge(f: AgentRunFinding): { label: string; tone: 'success' | 'info' | 'neutral' } {
  if (f.verdict === 'accepted') {
    return { label: `Принята → ${f.key}${f.inBacklog ? ' в бэклоге' : ''}`, tone: 'success' };
  }
  if (f.verdict === 'merged') {
    return { label: f.duplicateOfKey ? `Склеена с ${f.duplicateOfKey}` : 'Склеена с дублем', tone: 'info' };
  }
  return { label: `Отклонена: ${f.rejectLabel || f.rejectReason || 'без причины'}`, tone: 'neutral' };
}

async function acceptOne(f: AgentRunFinding): Promise<void> {
  if (loading.value || busyRecordId.value != null || bulkBusy.value) return;
  busyRecordId.value = f.recordId;
  try {
    await api.devIntake.accept(f.recordId, {});
    toast.success(`Задача ${f.key} принята`);
    emit('changed');
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Не удалось принять задачу');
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
    for (const f of targets) {
      try {
        await api.devIntake.accept(f.recordId, {});
        ok += 1;
      } catch {
        failed += 1;
      }
    }
    if (ok > 0) emit('changed');
    if (ok > 0 && failed === 0) toast.success(`Принято задач: ${ok}`);
    else if (ok > 0 && failed > 0) toast.error(`Принято ${ok}, не удалось принять ${failed}`);
    else toast.error('Не удалось принять находки');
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
    if (ok > 0 && failed === 0) toast.success(`Отклонено задач: ${ok}`);
    else if (ok > 0 && failed > 0) toast.error(`Отклонено ${ok}, не удалось отклонить ${failed}`);
    else toast.error('Не удалось отклонить находки');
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
      title: `Повторный прогон: ${run.value.title}`.slice(0, 240),
      versionLabel: run.value.versionLabel,
      scopeSummary: run.value.scopeSummary,
      status: 'running',
    });
    toast.success('Создан новый прогон агента');
    emit('open-run', created.id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Не удалось запустить повторный прогон');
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
      <Loader2 class="size-4 animate-spin" /> Загружаем прогон агента…
    </div>

    <p v-else-if="error" role="alert" class="flex flex-1 items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      <AlertTriangle class="size-4 shrink-0" />
      <span class="min-w-0 flex-1">{{ error }}</span>
      <Button type="button" size="sm" variant="outline" @click="load">Повторить</Button>
      <Button type="button" size="sm" variant="ghost" @click="emit('back')">К разбору</Button>
    </p>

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
              <ArrowLeft class="size-3.5" /> Назад к разбору
            </Button>
            <h2 class="text-2xl font-semibold tracking-tight text-foreground">
              {{ run.title }} · {{ formatRunDate(run.startedAt) }}
            </h2>
            <p class="mt-0.5 text-sm text-muted-foreground">{{ headerSubtitle }}</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="ghost" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" @click="focusScope">
              <ListFilter class="size-3.5" /> Что проверял
            </Button>
            <Button type="button" size="sm" variant="default" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" :disabled="repeating" data-test="agent-run-repeat" @click="repeatRun">
              <RefreshCw class="size-3.5" :class="repeating ? 'animate-spin' : ''" /> Повторить прогон
            </Button>
          </div>
        </div>

        <!-- Фильтры -->
        <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Фильтр находок прогона">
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
              <span class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Ждут разбора · {{ pendingItems.length }}
              </span>
              <div class="flex items-center gap-2">
                <span class="text-xs text-muted-foreground max-sm:hidden">разберите пачкой или по одной</span>
                <Button type="button" size="sm" variant="ghost" class="h-7 px-2 text-xs" :disabled="bulkBusy" data-test="agent-run-accept-all" @click="acceptAllPending">
                  Принять все
                </Button>
                <Button type="button" size="sm" variant="ghost" class="h-7 px-2 text-xs" :disabled="bulkBusy" data-test="agent-run-reject-all" @click="openRejectAllDialog">
                  Отклонить все
                </Button>
              </div>
            </div>
            <div
              v-for="f in pendingItems"
              :key="f.recordId"
              :data-test="`agent-run-finding-${f.recordId}`"
              class="flex items-center gap-3 border-b border-border px-4 py-3 text-sm"
            >
              <div class="flex size-8 shrink-0 items-center justify-center rounded-md bg-purple-100 text-purple-700 dark:bg-purple-950/60 dark:text-purple-300">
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
                <Check class="size-3.5" /> Принять
              </Button>
            </div>
          </template>

          <template v-if="triagedItems.length">
            <div class="border-b border-border bg-muted/40 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Разобраны · {{ triagedItems.length }}
            </div>
            <div
              v-for="f in triagedItems"
              :key="f.recordId"
              :data-test="`agent-run-finding-${f.recordId}`"
              class="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 text-sm last:border-b-0"
            >
              <div class="flex size-8 shrink-0 items-center justify-center rounded-md bg-purple-100 text-purple-700 dark:bg-purple-950/60 dark:text-purple-300">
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

          <p v-if="!pendingItems.length && !triagedItems.length" class="px-4 py-8 text-center text-sm text-muted-foreground">
            По выбранному фильтру находок нет.
          </p>
        </div>

        <p class="text-xs text-muted-foreground">
          Прогон создаёт агент в начале тестирования. Все его задачи попадают в «Разбор» проекта и разбираются человеком.
        </p>
      </div>

      <!-- Правая колонка: Итог прогона -->
      <aside class="flex w-full shrink-0 flex-col gap-4 rounded-xl border border-border bg-card p-5 shadow-xs xl:w-[26rem]" data-test="agent-run-summary">
        <div class="text-xs text-muted-foreground">
          {{ run.agentName }}<template v-if="run.initiatorName"> · запустил {{ run.initiatorName }}</template> · {{ timeRangeText }}
        </div>
        <h3 class="text-xl font-semibold tracking-tight text-foreground">
          Найдено {{ run.counts.total }} задач, принято {{ run.counts.accepted }}
        </h3>
        <div class="flex flex-wrap gap-1.5">
          <DevTag tone="success" small>Принято {{ run.counts.accepted }}</DevTag>
          <DevTag tone="neutral" small>Отклонено {{ run.counts.rejected }}</DevTag>
          <DevTag v-if="run.counts.pending > 0" tone="warning" small>Ждут {{ run.counts.pending }}</DevTag>
        </div>

        <!-- Что проверял -->
        <section ref="scopeRef" class="flex flex-col gap-2">
          <div class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Что проверял</div>
          <div class="flex items-start gap-3">
            <a
              v-if="safeRecordingUrl"
              :href="safeRecordingUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="flex h-16 w-24 shrink-0 flex-col items-center justify-center gap-1 rounded-md border border-border bg-muted/40 px-2 text-center text-xs text-primary hover:bg-muted"
            >
              <ExternalLink class="size-3.5" />
              <span>запись</span>
            </a>
            <div v-else class="flex h-16 w-24 shrink-0 items-center justify-center rounded-md border border-border bg-muted/40 px-2 text-center text-xs text-muted-foreground">
              запись прогона
            </div>
            <div class="min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground">
              <p v-if="run.scopeSummary">{{ run.scopeSummary }}</p>
              <p class="mt-0.5">
                {{ [
                  run.screensChecked ? `${run.screensChecked} экранов` : '',
                  run.actionsCount ? `${run.actionsCount} действий` : '',
                  formatDuration(run.durationSec),
                ].filter(Boolean).join(', ') || 'Параметры охвата не переданы' }}
              </p>
            </div>
          </div>
        </section>

        <!-- Качество прогона -->
        <section class="flex flex-col gap-2">
          <div class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Качество прогона</div>
          <dl class="space-y-2 text-sm">
            <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
              <dt class="text-muted-foreground">Принято</dt>
              <dd class="text-foreground">
                {{ run.quality.accepted }} из {{ run.quality.total }}<template v-if="run.quality.acceptancePct != null"> · {{ run.quality.acceptancePct }} %</template>
              </dd>
            </div>
            <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
              <dt class="text-muted-foreground">Дубли</dt>
              <dd class="text-foreground">
                {{ run.quality.merged }} склеено<template v-if="run.duplicatesSkipped > 0"> · ещё {{ run.duplicatesSkipped }} агент отсеял сам</template>
              </dd>
            </div>
            <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
              <dt class="text-muted-foreground">Отклонено</dt>
              <dd class="text-foreground">
                {{ run.quality.rejected }}<template v-if="run.quality.rejectionReasons.length">: {{ run.quality.rejectionReasons.map((r) => `${r.label} — ${r.count}`).join(', ') }}</template>
              </dd>
            </div>
            <div class="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
              <dt class="text-muted-foreground">Расход</dt>
              <dd class="text-foreground">
                {{ [formatTokens(run.tokensUsed), formatDuration(run.durationSec)].filter(Boolean).join(' · ') }}
              </dd>
            </div>
          </dl>
        </section>

        <!-- Что поправить у агента -->
        <section v-if="run.quality.advice" class="flex flex-col gap-1.5" data-test="agent-run-advice">
          <div class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Что поправить у агента</div>
          <div class="rounded-lg bg-status-warning-bg p-3 text-xs">
            <p class="font-medium text-status-warning-fg">{{ run.quality.advice.title }}</p>
            <p class="mt-1 text-muted-foreground">{{ run.quality.advice.body }}</p>
          </div>
        </section>

        <div class="flex flex-wrap gap-2">
          <Button v-if="run.counts.pending > 0" type="button" variant="default" size="sm" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" @click="filter = 'pending'">
            <Check class="size-3.5" /> Разобрать оставшиеся {{ run.counts.pending }}
          </Button>
          <Button
            v-if="run.projectId != null"
            type="button"
            size="sm"
            variant="outline"
            @click="emit('open-settings', run.projectId)"
          >Настроить агента</Button>
        </div>

        <p class="text-xs text-muted-foreground">
          Прогон хранит всё, что агент нашёл за один запуск.
        </p>
      </aside>
    </template>

    <Dialog v-model:open="bulkRejectOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Отклонить оставшиеся находки ({{ pendingItems.length }})</DialogTitle>
          <DialogDescription>Выберите причину — она попадёт в статистику качества прогона и советы по настройке агента.</DialogDescription>
        </DialogHeader>
        <form class="flex flex-col gap-3" @submit.prevent="rejectAllPending">
          <div class="flex flex-col gap-1">
            <label class="text-xs font-medium text-muted-foreground">Причина отклонения</label>
            <DevSelect v-model="bulkRejectKey" :options="rejectReasonOptions" aria-label="Причина отклонения" />
          </div>
          <div class="flex flex-col gap-1">
            <label class="text-xs font-medium text-muted-foreground">Пояснение (по желанию)</label>
            <Input v-model="bulkRejectNote" maxlength="300" placeholder="Например: уже исправлено в текущем релизе" />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="default" :disabled="bulkBusy" @click="bulkRejectOpen = false">Отмена</Button>
            <Button type="submit" variant="destructive" size="default" :disabled="bulkBusy" data-test="agent-run-reject-confirm">
              {{ bulkBusy ? 'Отклоняем…' : `Отклонить (${pendingItems.length})` }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </div>
</template>
