<script setup lang="ts">
// Релиз продукта над вехами его доски (GitLab #386, #392): паспорт, состояние, запуск,
// ход, выкладка, задачи по группам и закрытие. У доски вех обычного проекта не показывается ничего.
import { computed, ref, watch } from 'vue';
import { sprintDropReasonByKey } from '@avateam/shared';
import { api, type Board, type ReleaseCloseDecisionRecord } from '../api';
import type { DevEpicItem } from '../api/dev-epics';
import type { ReleaseCard, ReleaseInput, ReleaseTasks } from '../api/dev-product-releases';
import type { SecurityVulnSummary } from '../api/dev-security';
import type { ReleaseDocsRemindersResult } from '../api/dev-docs-reminder';
import type { ReleaseAgentContribution } from '../api/dev-agent-analytics';
import { hashUrl } from '../records/record-link';
import { AlertTriangle, BookOpen, Bot, Lock, ShieldAlert } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { localDateInput } from './dev-dates';
import DevEpicsSection from './DevEpicsSection.vue';
import DevReleaseAddTask from './DevReleaseAddTask.vue';
import DevReleaseCloseDialog from './DevReleaseCloseDialog.vue';
import DevReleaseForm from './DevReleaseForm.vue';
import DevReleaseProgress from './DevReleaseProgress.vue';
import DevReleasePublicationBox from './DevReleasePublicationBox.vue';
import DevReleaseStart from './DevReleaseStart.vue';
import DevReleaseTasks from './DevReleaseTasks.vue';
import DevTag from './DevTag.vue';
import type { DevTone } from './dev-tones';
import {
  BUSINESS_FIELDS, missingText, RELEASE_STATE, releaseSubtitle, releaseTitle,
} from './product-release';
import { openLeft, sprintsText } from './release-tasks';
import { formatMoney, t, tp } from '@/i18n';

const props = defineProps<{
  board: Board;
  /** Карточки доски: сменились — доли могли измениться. */
  cards: readonly unknown[];
  /** Доски, куда можно перенести незакрытые карточки. */
  boards?: Board[];
  /** Карточка открыта не на самой доске: показать переход к ней. */
  showBoard?: boolean;
}>();
/** Доска стала релизом, сменились паспорт, версия, срок или релиз запустили. */
const emit = defineEmits<{
  (e: 'changed'): void;
  (e: 'closed'): void;
  (e: 'open-record', id: number): void;
  (e: 'open-board'): void;
  (e: 'build'): void;
  (e: 'open-version', productId: number, versionKey: `release:${number}`): void;
  (e: 'open-qa', releaseId: number): void;
}>();

const release = ref<ReleaseCard | null>(null);
/** Ответ уже приходил: пустой ответ — «не найден», а не вечная загрузка. */
const loaded = ref(false);
const error = ref('');
/** Управляет доской: делает её релизом и назначает ответственного. */
const manages = computed(() => !props.board.closedAt && props.board.canManage !== false);
const mayEdit = computed(() => !props.board.closedAt && release.value?.canRun === true);
const mayStart = computed(() => mayEdit.value && release.value !== null && !release.value.startedAt);
const mayClose = computed(() => mayEdit.value && release.value?.state === 'active');
const canMake = computed(() => !props.board.release && props.board.projectIsProduct === true && manages.value);

/** Задачи приходят отдельным запросом: паспорт и кнопки их не ждут. */
const data = ref<ReleaseTasks | null>(null);
const tasksError = ref('');
let tasksRequest = 0;
async function loadTasks(): Promise<void> {
  const current = ++tasksRequest;
  tasksError.value = '';
  try {
    const result = await api.devProductReleases.tasksOf(props.board.id);
    if (current === tasksRequest) data.value = result;
  } catch (e) {
    if (current === tasksRequest) tasksError.value = e instanceof Error ? e.message : t('Не удалось загрузить задачи релиза');
  }
}
const sprints = computed(() => (data.value ? sprintsText(data.value.tasks) : ''));
const left = computed(() => (data.value ? openLeft(data.value.tasks) : 0));
const unverifiedCount = computed(() => release.value?.unverifiedCount ?? 0);

function decisionBadge(d: ReleaseCloseDecisionRecord): { label: string; tone: DevTone } {
  if (d.action === 'next_release') {
    return {
      label: d.targetReleaseName ? t('В «{v0}»', { v0: d.targetReleaseName }) : t('В следующий релиз'),
      tone: 'info',
    };
  }
  if (d.action === 'backlog') {
    return { label: t('В бэклог'), tone: 'neutral' };
  }
  const reasonLabel = sprintDropReasonByKey(d.dropReason)?.label;
  return {
    label: reasonLabel ? t('Не делаем · {v0}', { v0: reasonLabel }) : t('Не делаем'),
    tone: 'warning',
  };
}

const epics = ref<DevEpicItem[]>([]);
const securitySummary = ref<SecurityVulnSummary | null>(null);
const securityExpanded = ref(false);
const docsReminders = ref<ReleaseDocsRemindersResult | null>(null);
const crossProjectBlockers = computed(() => release.value?.crossProjectBlockers ?? []);
const agentContribution = ref<ReleaseAgentContribution | null>(null);
let securityRequest = 0;
let docsRequest = 0;
let agentRequest = 0;
async function loadSecurity(releaseId: number): Promise<void> {
  if (!api.devSecurity?.summary) {
    securitySummary.value = null;
    return;
  }
  const current = ++securityRequest;
  try {
    const res = await api.devSecurity.summary({ releaseId });
    if (current === securityRequest) securitySummary.value = res;
  } catch {
    if (current === securityRequest) securitySummary.value = null;
  }
}
async function loadDocsReminders(boardId: number): Promise<void> {
  if (!api.devDocsReminder?.ofRelease) {
    docsReminders.value = null;
    return;
  }
  const current = ++docsRequest;
  try {
    const res = await api.devDocsReminder.ofRelease(boardId);
    if (current === docsRequest) docsReminders.value = res;
  } catch {
    if (current === docsRequest) docsReminders.value = null;
  }
}
function releaseWikiHref(wikiPageId: number): string {
  return hashUrl(`view=dev&wiki=${wikiPageId}`);
}
async function loadAgentContribution(releaseId: number): Promise<void> {
  if (!api.devAgentAnalytics?.read) {
    agentContribution.value = null;
    return;
  }
  const current = ++agentRequest;
  try {
    const res = await api.devAgentAnalytics.read({ releaseId });
    if (current === agentRequest) agentContribution.value = res.releaseSummary;
  } catch {
    if (current === agentRequest) agentContribution.value = null;
  }
}
function formatAgentTokens(n: number): string {
  if (n >= 1_000_000) return t('{v0} млн', { v0: (n / 1_000_000).toFixed(2).replace('.', ',') });
  if (n >= 1_000) return t('{v0} тыс.', { v0: (n / 1_000).toFixed(1).replace('.', ',') });
  return String(n);
}

let request = 0;
async function load(): Promise<void> {
  const current = ++request;
  if (release.value?.boardId !== props.board.id) {
    release.value = null;
    data.value = null;
    epics.value = [];
    securitySummary.value = null;
    securityExpanded.value = false;
    docsReminders.value = null;
    agentContribution.value = null;
    loaded.value = false;
  }
  error.value = '';
  if (!props.board.release) return;
  void loadTasks();
  try {
    const result = await api.devProductReleases.ofBoard(props.board.id);
    if (current !== request) return;
    release.value = result.release;
    loaded.value = true;
    if (result.release) {
      void loadSecurity(result.release.id);
      void loadDocsReminders(props.board.id);
      void loadAgentContribution(result.release.id);
    }
  } catch (e) {
    if (current === request) error.value = e instanceof Error ? e.message : t('Не удалось посчитать готовность релиза');
  }
}
watch([() => props.board.id, () => props.board.release?.id, () => props.cards], () => { void load(); }, { immediate: true });

const closing = ref(false);
const editing = ref(false);
const saving = ref(false);
/** Открыта «Проверка перед запуском». */
const checking = ref(false);
const starting = ref(false);
const today = (): string => localDateInput(new Date().toISOString());
watch(() => props.board.id, () => { editing.value = false; checking.value = false; closing.value = false; });
function edit(): void {
  checking.value = false;
  editing.value = true;
}
async function save(value: ReleaseInput): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  const making = !props.board.release;
  try {
    await api.devProductReleases.save(props.board.id, value);
    editing.value = false;
    toast.success(making ? t('Доска стала релизом продукта') : t('Релиз сохранён'));
    emit('changed');
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить релиз'));
  } finally {
    saving.value = false;
  }
}
async function start(): Promise<void> {
  if (starting.value) return;
  starting.value = true;
  const boardId = props.board.id;
  try {
    const result = await api.devProductReleases.start(boardId);
    toast.success(t('Релиз в работе'));
    if (boardId === props.board.id) {
      request += 1;
      release.value = result.release;
      checking.value = false;
      void loadTasks();
    }
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось запустить релиз'));
    // Пока смотрели на проверку, релиз могли изменить или закрыть.
    await load();
  } finally {
    starting.value = false;
  }
}
</script>

<template>
  <section v-if="release || error || canMake || editing" :class="release && !editing ? 'flex flex-col gap-3' : 'rounded-lg border border-border px-3 py-2.5'" class="text-sm" :aria-label="t('Релиз продукта')" data-test="release-card">
    <DevReleaseForm
      v-if="editing" :key="board.id" :release="release" :version="board.release?.version ?? null" :ends-on="board.endsOn ?? null" :goal="board.goal ?? null"
      :can-assign="manages" :saving="saving" @submit="save" @cancel="editing = false"
    />
    <div v-else-if="canMake" class="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p class="min-w-0 flex-1 basis-60 text-muted-foreground">{{ t('Эта доска может стать релизом продукта: в него войдут задачи всех проектов в составе.') }}</p>
      <Button type="button" size="sm" variant="outline" data-test="release-make" @click="edit">{{ t('Сделать релизом продукта') }}</Button>
    </div>
    <p v-else-if="error && !release" role="alert" class="flex items-center gap-3 text-destructive">
      <span class="min-w-0 flex-1">{{ error }}</span>
      <Button type="button" size="sm" variant="outline" @click="load">{{ t('Повторить') }}</Button>
    </p>
    <template v-else-if="release">
      <div class="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div class="min-w-0 flex-1 basis-60">
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <h3 class="min-w-0 truncate text-lg font-semibold" :title="releaseTitle(release)">{{ releaseTitle(release) }}</h3>
            <DevTag class="shrink-0" :tone="RELEASE_STATE[release.state].dot" data-test="release-state">{{ t(RELEASE_STATE[release.state].text) }}</DevTag>
            <Button
              v-if="securitySummary && securitySummary.totalOpen > 0"
              type="button"
              variant="outline"
              size="xs"
              class="h-auto min-h-6 shrink-0 gap-1 rounded-full px-2 py-0.5 text-xs shadow-none motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :class="securitySummary.criticalCount > 0
                ? 'border-status-danger-border bg-status-danger-bg text-status-danger-fg hover:border-status-danger-border hover:bg-status-danger-bg/80'
                : 'border-status-warning-border bg-status-warning-bg text-status-warning-fg hover:border-status-warning-border hover:bg-status-warning-bg/80'"
              :aria-expanded="securityExpanded"
              data-test="release-security-badge"
              @click="securityExpanded = !securityExpanded"
            >
              <ShieldAlert aria-hidden="true" />
              <span>{{ t('Уязвимости:') }} {{ securitySummary.totalOpen }}</span>
            </Button>
          </div>
          <p class="text-xs text-muted-foreground" data-test="release-subtitle">{{ releaseSubtitle(release) }}<template v-if="sprints"> · {{ sprints }}</template></p>
        </div>
        <div v-if="showBoard && board.closedAt" class="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" data-test="release-version-page" @click="emit('open-version', release.productId, `release:${release.id}`)">{{ t('Страница версии') }}</Button>
          <Button type="button" size="sm" variant="ghost" data-test="release-board" @click="emit('open-board')">{{ t('Открыть доской') }}</Button>
        </div>
        <div v-if="!board.closedAt" class="flex flex-wrap items-center gap-2">
          <Button v-if="showBoard" type="button" size="sm" variant="outline" data-test="release-version-page" @click="emit('open-version', release.productId, `release:${release.id}`)">{{ t('Страница версии') }}</Button>
          <Button v-if="showBoard" type="button" size="sm" variant="ghost" data-test="release-board" @click="emit('open-board')">{{ t('Открыть доской') }}</Button>
          <Button v-if="mayEdit" type="button" size="sm" variant="ghost" data-test="release-edit" @click="edit">{{ t('Изменить') }}</Button>
          <DevReleaseAddTask :release-id="release.id" :release-name="release.name" :running="release.state === 'active'" @added="load" @stale="load" />
          <Button v-if="mayStart && !checking" type="button" size="sm" :variant="showBoard ? 'outline' : 'default'" data-test="release-start" @click="checking = true">{{ t('Запустить релиз') }}</Button>
          <Button v-if="showBoard && !release.startedAt" type="button" variant="default" size="sm" data-test="release-build" @click="emit('build')">{{ t('Собрать релиз') }}</Button>
          <Button v-if="mayClose" type="button" variant="default" size="sm" data-test="release-close" @click="closing = true">{{ t('Закрыть релиз…') }}</Button>
        </div>
      </div>

      <DevReleaseStart
        v-if="checking && mayStart" :release="release" :today="today()" :starting="starting"
        @start="start" @fill="edit" @cancel="checking = false"
      />
      <p v-else-if="mayEdit && release.missing.length" class="text-xs text-status-warning-fg" data-test="release-missing">
        {{ release.startedAt ? t('Не хватает') : t('Чтобы запустить, заполните') }}: {{ missingText(release.missing) }}.
      </p>

      <div
        v-if="!board.closedAt && unverifiedCount > 0"
        class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-status-warning-border bg-status-warning-bg px-3 py-2 text-xs text-status-warning-fg"
        data-test="release-unverified-banner"
      >
        <span>
          {{ unverifiedCount === 1 ? t('Ждёт проверки QA') : t('Ждут проверки QA') }}:
          <strong class="font-semibold tabular-nums">{{ unverifiedCount }}</strong>
          {{ tp(unverifiedCount, ['задача', 'задачи', 'задач'], ['task', 'tasks']) }} {{ t('релиза') }} </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          class="min-h-7 bg-background text-xs text-foreground"
          data-test="release-unverified-btn"
          @click="emit('open-qa', release.id)"
        > {{ t('Открыть «Проверку»') }} </Button>
      </div>

      <section
        v-if="release.state === 'released' && release.closeDecisions"
        class="rounded-lg border border-border bg-card px-3 py-3 sm:px-4"
        :aria-label="t('Итоги закрытия релиза')"
        data-test="release-close-decisions"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h4 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Итоги закрытия релиза') }}</h4>
          <div class="flex flex-wrap items-center gap-1.5" data-test="release-close-decisions-summary">
            <DevTag tone="success">{{ t('Выполнено:') }} {{ release.closeDecisions.summary.done }}</DevTag>
            <DevTag tone="info">{{ t('В следующий релиз:') }} {{ release.closeDecisions.summary.movedToNext }}</DevTag>
            <DevTag tone="neutral">{{ t('В бэклог:') }} {{ release.closeDecisions.summary.returnedToBacklog }}</DevTag>
            <DevTag :tone="release.closeDecisions.summary.dropped > 0 ? 'warning' : 'neutral'"> {{ t('Не делаем:') }} {{ release.closeDecisions.summary.dropped }}
            </DevTag>
          </div>
        </div>
        <ul v-if="release.closeDecisions.decisions.length" class="mt-2.5 divide-y divide-border rounded-md border border-border">
          <li
            v-for="d in release.closeDecisions.decisions"
            :key="d.recordId"
            class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
            :data-test="`release-decision-item-${d.recordId}`"
          >
            <div class="min-w-0 flex-1 basis-52">
              <Button
                type="button"
                variant="link"
                size="xs"
                class="h-auto min-h-6 max-w-full justify-start border-0 rounded p-0 text-left text-xs font-medium text-foreground underline-offset-2 hover:text-primary"
                @click="emit('open-record', d.recordId)"
              >
                <span class="truncate">{{ d.title }}</span>
              </Button>
              <p v-if="d.dropNote" class="text-xs text-muted-foreground">{{ d.dropNote }}</p>
            </div>
            <DevTag :tone="decisionBadge(d).tone" class="shrink-0">{{ decisionBadge(d).label }}</DevTag>
          </li>
        </ul>
        <p v-else class="mt-2 text-xs text-muted-foreground"> {{ t('Все задачи релиза были завершены к моменту закрытия.') }} </p>
      </section>

      <section class="rounded-lg border border-border bg-card px-3 py-3 sm:px-4" :aria-label="t('Бизнес-задача релиза')" data-test="release-business">
        <h4 class="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Бизнес-задача') }}</h4>
        <dl class="grid gap-x-4 gap-y-1.5 sm:grid-cols-[7rem_1fr]">
          <template v-for="f in BUSINESS_FIELDS" :key="f.key">
            <dt class="text-muted-foreground">{{ t(f.label) }}</dt>
            <dd class="min-w-0 whitespace-pre-line break-words max-sm:mb-1" :class="release[f.key] ? '' : 'text-muted-foreground'">{{ release[f.key] ?? t('не заполнено') }}</dd>
          </template>
        </dl>
      </section>

      <section
        v-if="securitySummary && securitySummary.totalOpen > 0"
        class="rounded-lg border px-3 py-2.5 sm:px-4"
        :class="securitySummary.criticalCount > 0
          ? 'border-status-danger-border bg-status-danger-bg text-status-danger-fg'
          : 'border-status-warning-border bg-status-warning-bg text-status-warning-fg'"
        role="status"
        :aria-label="t('Открытые уязвимости зависимостей')"
        data-test="release-security-banner"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 text-xs font-medium">
            <ShieldAlert class="size-4 shrink-0" aria-hidden="true" />
            <span> {{ t('Открытые уязвимости зависимостей:') }} {{ securitySummary.totalOpen }}
              <template v-if="securitySummary.criticalCount"> {{ t('(P0 критических:') }} {{ securitySummary.criticalCount }}</template>
              <template v-if="securitySummary.criticalCount && securitySummary.highCount">{{ t(', P1 высоких:') }} {{ securitySummary.highCount }})</template>
              <template v-else-if="securitySummary.criticalCount">)</template>
              <template v-else-if="securitySummary.highCount"> {{ t('(P1 высоких:') }} {{ securitySummary.highCount }})</template>
            </span>
          </div>
          <Button type="button" size="sm" variant="ghost" class="h-7 text-xs" @click="securityExpanded = !securityExpanded">
            {{ securityExpanded ? t('Скрыть список') : t('Показать задачи') }}
          </Button>
        </div>
        <ul v-if="securityExpanded" class="mt-2 space-y-1 border-t border-border/50 pt-2 text-xs">
          <li v-for="v in securitySummary.items.slice(0, 10)" :key="v.id" class="flex flex-wrap items-center gap-2">
            <DevTag small :tone="v.severity === 'P0' ? 'danger' : 'warning'">{{ v.severity }}</DevTag>
            <Button
              type="button"
              variant="link"
              size="xs"
              class="h-auto min-w-0 flex-1 justify-start border-0 rounded p-0 text-left text-xs font-medium text-current underline-offset-2"
              :data-test="`release-vuln-open-${v.id}`"
              @click="emit('open-record', v.id)"
            ><span class="truncate">{{ v.key }} {{ v.title }}</span></Button>
            <span v-if="v.fixedVersion" class="shrink-0 opacity-80">{{ t('фикс ≥') }} {{ v.fixedVersion }}</span>
          </li>
        </ul>
      </section>

      <section
        v-if="crossProjectBlockers.length > 0"
        class="rounded-lg border border-status-warning-border bg-status-warning-bg px-3 py-2.5 text-status-warning-fg sm:px-4"
        role="status"
        :aria-label="t('Блокеры из других проектов')"
        data-test="release-cross-blockers"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 text-xs font-semibold">
            <AlertTriangle class="size-4 shrink-0" aria-hidden="true" />
            <span>{{ t('Блокеры из других проектов') }}</span>
            <DevTag small tone="warning">{{ crossProjectBlockers.length }}</DevTag>
          </div>
          <span class="text-xs opacity-85">{{ t('Риск срока релиза') }}</span>
        </div>
        <ul class="mt-2 space-y-1.5 border-t border-border/50 pt-2 text-xs">
          <li
            v-for="(risk, idx) in crossProjectBlockers"
            :key="`${risk.taskId}-${risk.blocker.hidden ? `hidden-${idx}` : risk.blocker.id}`"
            class="flex flex-wrap items-center gap-x-2 gap-y-1"
            :data-test="`release-cross-blocker-row-${risk.taskId}`"
          >
            <Button
              type="button"
              variant="link"
              size="xs"
              class="h-auto min-h-6 max-w-full justify-start gap-1 border-0 rounded p-0 text-xs font-medium text-current underline-offset-2"
              @click="emit('open-record', risk.taskId)"
            >
              <span class="shrink-0 tabular-nums">{{ risk.taskKey }}</span>
              <span class="truncate">{{ risk.taskTitle }}</span>
            </Button>
            <span class="shrink-0 opacity-80">{{ t('→ ждёт') }}</span>
            <span
              v-if="risk.blocker.hidden"
              class="inline-flex min-h-6 items-center gap-1 rounded border border-status-warning-border bg-background/70 px-2 py-0.5 font-medium text-foreground"
              data-test="release-cross-blocker-hidden"
            >
              <Lock class="size-3 shrink-0" aria-hidden="true" />
              {{ risk.blocker.title }}
            </span>
            <template v-else>
              <Button
                type="button"
                variant="link"
                size="xs"
                class="h-auto min-h-6 max-w-full justify-start gap-1 border-0 rounded p-0 text-xs font-medium text-current underline-offset-2"
                @click="risk.blocker.id != null && emit('open-record', risk.blocker.id)"
              >
                <span class="shrink-0 tabular-nums">{{ risk.blocker.key }}</span>
                <span class="truncate">{{ risk.blocker.title }}</span>
              </Button>
              <DevTag v-if="risk.blocker.projectName" small tone="neutral" class="shrink-0">
                {{ risk.blocker.projectName }}
              </DevTag>
            </template>
          </li>
        </ul>
      </section>

      <section
        v-if="docsReminders && docsReminders.items.length > 0"
        class="rounded-lg border border-border bg-card px-3 py-3 sm:px-4"
        :aria-label="t('Страницы вики к обновлению')"
        data-test="release-docs-reminders"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <BookOpen class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <h4 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Страницы вики к обновлению') }}</h4>
          </div>
          <DevTag small :tone="docsReminders.pendingCount > 0 ? 'warning' : 'success'">
            {{ docsReminders.pendingCount > 0 ? t('Осталось обновить: {v0} из {v1}', { v0: docsReminders.pendingCount, v1: docsReminders.totalCount }) : t('Обновлено: {v0}', { v0: docsReminders.totalCount }) }}
          </DevTag>
        </div>
        <ul class="mt-2 divide-y divide-border rounded-md border border-border text-xs">
          <li
            v-for="(doc, idx) in docsReminders.items"
            :key="doc.wikiPageId ?? `doc-${idx}`"
            class="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
            :data-test="`release-doc-reminder-${idx}`"
          >
            <div class="flex min-w-0 flex-1 basis-52 flex-wrap items-center gap-2">
              <span v-if="!doc.wikiVisible" class="inline-flex items-center gap-1 text-muted-foreground">
                <Lock class="size-3 shrink-0" aria-hidden="true" />
                {{ doc.title }}
              </span>
              <a
                v-else-if="doc.wikiPageId != null"
                :href="releaseWikiHref(doc.wikiPageId)"
                class="min-w-0 truncate font-medium text-primary underline-offset-2 hover:underline"
              >
                {{ doc.title }}
              </a>
              <span v-else class="min-w-0 truncate font-medium text-foreground">{{ doc.title }}</span>
              <span class="flex flex-wrap items-center gap-1">
                <Button
                  v-for="t in doc.tasks"
                  :key="t.recordId"
                  type="button"
                  variant="outline"
                  size="xs"
                  class="h-auto min-h-6 rounded bg-muted/40 px-1.5 py-0.5 text-xs font-normal tabular-nums shadow-none hover:border-primary hover:text-primary motion-safe:active:translate-y-0"
                  :title="`${t.key} ${t.title}`"
                  @click="emit('open-record', t.recordId)"
                >
                  {{ t.key }}
                </Button>
              </span>
            </div>
            <DevTag small :tone="doc.allUpdated ? 'success' : 'warning'" class="shrink-0">
              {{ doc.allUpdated ? t('Обновлено') : t('Ждёт ({v0})', { v0: doc.pendingTasksCount }) }}
            </DevTag>
          </li>
        </ul>
      </section>

      <DevReleaseProgress :release="release" :data="data" />
      <DevReleasePublicationBox
        v-if="release.state === 'active' || release.state === 'released'"
        :key="`${board.id}:${release.state}`"
        :board-id="board.id"
        :can-edit="release.canRun === true"
        @open-record="emit('open-record', $event)"
      />
      <div
        v-if="agentContribution && (agentContribution.agentDoneTasks > 0 || agentContribution.agentTaskCount > 0 || agentContribution.totalTokens > 0)"
        class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
        data-test="release-agent-contribution"
      >
        <div class="flex flex-wrap items-center gap-1.5">
          <Bot class="size-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span class="font-medium text-foreground">{{ t('Вклад агентов:') }}</span>
          <span class="tabular-nums">
            {{ agentContribution.doneTasks > 0 ? agentContribution.agentDoneTasks : agentContribution.agentTaskCount }} {{ t('из') }} {{ agentContribution.doneTasks > 0 ? agentContribution.doneTasks : agentContribution.totalTasks }} {{ t('задач (') }}{{ agentContribution.agentSharePct }}%)
          </span>
          <template v-if="agentContribution.totalTokens > 0">
            <span aria-hidden="true">·</span>
            <span class="tabular-nums">{{ formatAgentTokens(agentContribution.totalTokens) }} {{ t('ток.') }}</span>
            <span aria-hidden="true">·</span>
            <span class="tabular-nums">~{{ formatMoney(Math.round(agentContribution.costRub), { currency: 'RUB', fractionDigits: 0 }) }}</span>
          </template>
        </div>
      </div>
      <DevEpicsSection
        :release-id="release.id"
        :product-id="release.productId"
        :release-closed="Boolean(board.closedAt)"
        :can-edit="mayEdit"
        :release-tasks="data?.tasks"
        @open-record="emit('open-record', $event)"
        @changed="load"
        @loaded="epics = $event"
      />
      <DevReleaseTasks v-if="data" :release="release" :data="data" :epics="epics" @open-record="emit('open-record', $event)" />
      <p v-else-if="!tasksError" role="status" class="rounded-lg border border-border px-4 py-6 text-center text-muted-foreground">{{ t('Загружаем задачи релиза…') }}</p>
      <p v-if="tasksError" role="alert" class="flex items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive">
        <span class="min-w-0 flex-1">{{ tasksError }}</span>
        <Button type="button" size="sm" variant="outline" @click="loadTasks">{{ t('Повторить') }}</Button>
      </p>
      <p v-if="release.state === 'active'" class="text-xs text-muted-foreground" data-test="release-close-note">
        <template v-if="left">{{ t('Открытых задач:') }} {{ left }}{{ t('. При закрытии можно решить судьбу каждой: перенести в следующий релиз, вернуть в бэклог или отменить.') }} </template> {{ t('Закрыть релиз может его ответственный или тот, кто управляет доской.') }} </p>
      <DevReleaseCloseDialog v-if="closing" v-model:open="closing" :board="board" :boards="boards" @closed="emit('closed')" />
    </template>
  </section>
  <!-- Карточка занимает половину экрана: пустая половина неотличима от поломки. На доске вех пустоты нет — там её вехи. -->
  <p v-else-if="showBoard" role="status" class="rounded-lg border border-border px-4 py-8 text-center text-sm text-muted-foreground" data-test="release-wait">
    {{ loaded ? t('Релиз не найден: его убрали, или вам не видны его задачи.') : t('Загружаем релиз…') }}
  </p>
</template>
