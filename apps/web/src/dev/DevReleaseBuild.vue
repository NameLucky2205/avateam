<script setup lang="ts">
// Сборка релиза до запуска (GitLab #392): бизнес-задача, версия и срок, состав, вехи, проверка.
// Каждый шаг сохраняется сразу, отдельного черновика нет: до запуска весь релиз — черновик.
import { computed, nextTick, ref, watch } from 'vue';
import { api, type Board } from '../api';
import type { ReleaseBuild, ReleaseCard, ReleaseInput, ReleaseSuggestions, ReleaseTasks } from '../api/dev-product-releases';
import { escapeHtml } from '../records/document-utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { toast } from '@/components/ui/sonner';
import { ChevronDown, ChevronRight } from '@/components/icons';
import { tasksText } from './backlog-rows';
import { dayWithYear, localDateInput } from './dev-dates';
import DevEpicsSection from './DevEpicsSection.vue';
import DevReleaseAddTask from './DevReleaseAddTask.vue';
import DevReleaseEstimate from './DevReleaseEstimate.vue';
import DevReleaseForm from './DevReleaseForm.vue';
import DevReleaseStart from './DevReleaseStart.vue';
import DevReleaseSuggestions from './DevReleaseSuggestions.vue';
import DevReleaseTaskRow from './DevReleaseTaskRow.vue';
import DevTag from './DevTag.vue';
import { BUSINESS_FIELDS, RELEASE_STATE, releaseSubtitle, releaseTitle } from './product-release';
import { buildChecks, buildForecast, buildGroups, buildSteps, releaseVolume, STEP_OF, type BuildStepKey, type BuildTask } from './release-build';
import { shortDay } from './release-list';
import { t as tr } from '@/i18n';

const props = defineProps<{ board: Board; /** Запись изменили в панели рядом. */ changedAt?: unknown }>();
const emit = defineEmits<{ changed: []; started: []; back: []; 'open-record': [id: number]; 'open-board': [] }>();

const release = ref<ReleaseCard | null>(null);
const data = ref<ReleaseTasks | null>(null);
const build = ref<ReleaseBuild | null>(null);
const suggestions = ref<ReleaseSuggestions | null>(null);
const error = ref('');
const suggestError = ref('');
const now = new Date();
const today = localDateInput(now.toISOString());

let request = 0;
async function load(): Promise<void> {
  const current = ++request;
  const id = props.board.id;
  error.value = '';
  void loadSuggestions(current);
  try {
    const [card, tasks, parts] = await Promise.all([api.devProductReleases.ofBoard(id), api.devProductReleases.tasksOf(id), api.devProductReleases.buildOf(id)]);
    if (current !== request) return;
    if (card.release?.startedAt || card.release?.closedAt) { emit('started'); return; }
    if (!card.release || !parts.build) throw new Error(tr('Релиз не найден: его убрали в архив, или вам не видна его доска'));
    release.value = card.release;
    data.value = tasks;
    build.value = parts.build;
  } catch (e) {
    if (current === request) error.value = e instanceof Error ? e.message : tr('Не удалось открыть сборку релиза');
  }
}
/** Бэклог всего продукта читается дольше остального: экран его не ждёт. */
async function loadSuggestions(current: number): Promise<void> {
  suggestError.value = '';
  try {
    const found = await api.devProductReleases.suggestions(props.board.id);
    if (current === request) suggestions.value = found;
  } catch (e) {
    if (current === request) suggestError.value = e instanceof Error ? e.message : tr('Не удалось загрузить бэклог');
  }
}
watch(() => props.changedAt, () => { void load(); }, { immediate: true });
function changed(): void {
  void load();
  emit('changed');
}

const mayEdit = computed(() => release.value?.canRun === true);
const manages = computed(() => props.board.canManage !== false);
const tasks = computed(() => data.value?.tasks ?? []);
const volume = computed(() => (build.value ? releaseVolume(tasks.value, build.value.capacity, release.value?.endsOn ?? null, now) : null));
const forecast = computed(() => (build.value ? buildForecast(build.value.capacity, release.value?.endsOn ?? null, now) : null));
const groups = computed(() => (build.value ? buildGroups(tasks.value, build.value) : []));
const checks = computed(() => (build.value && volume.value ? buildChecks(tasks.value, build.value, volume.value) : []));
const steps = computed(() => (release.value && build.value ? buildSteps(release.value, tasks.value, build.value.milestones, checks.value, volume.value, now) : []));
const FORECAST = { ok: 'text-status-success-fg', warn: 'text-status-warning-fg', bad: 'text-status-danger-fg' } as const;

const root = ref<HTMLElement | null>(null);
async function go(step: BuildStepKey): Promise<void> {
  await nextTick();
  const target = root.value?.querySelector<HTMLElement>(`[data-step="${step}"]`);
  target?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  target?.focus({ preventScroll: true });
}
function fix(check: string): void {
  const step = STEP_OF[check] ?? 'check';
  if (mayEdit.value && (step === 'business' || step === 'terms')) editing.value = step;
  if (step === 'milestones') addingMilestone.value = canAddMilestone.value;
  if (check === 'estimates') opened.value = new Set(groups.value.filter((g) => g.tasks.some((t) => !t.closed && t.estimate === null)).map((g) => g.key));
  if (check === 'waits') opened.value = new Set(groups.value.filter((g) => g.tasks.some((t) => t.part?.waits.length)).map((g) => g.key));
  void go(step);
}

// ——— Паспорт
const editing = ref<'business' | 'terms' | null>(null);
const saving = ref(false);
async function save(value: ReleaseInput): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  try {
    await api.devProductReleases.save(props.board.id, value);
    editing.value = null;
    toast.success(tr('Черновик сохранён'));
    changed();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось сохранить релиз'));
  } finally {
    saving.value = false;
  }
}

// ——— Состав
const opened = ref<ReadonlySet<string>>(new Set());
function toggle(key: string): void {
  const next = new Set(opened.value);
  if (!next.delete(key)) next.add(key);
  opened.value = next;
}
const allOpen = computed(() => groups.value.length > 0 && groups.value.every((g) => opened.value.has(g.key)));
const removing = ref<number | null>(null);
async function remove(task: BuildTask): Promise<void> {
  if (removing.value !== null) return;
  removing.value = task.id;
  try {
    await api.devProductReleases.setTasks([task.id], null);
    toast.success(tr('{v0} убрана из релиза', { v0: task.key }));
    changed();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось убрать задачу из релиза'));
  } finally {
    removing.value = null;
  }
}

// ——— Вехи: карточка на доске релиза; критерий — её описание
const canAddMilestone = computed(() => !props.board.closedAt && props.board.columns.length > 0);
const addingMilestone = ref(false);
const milestone = ref({ title: '', dueAt: '', criterion: '' });
const savingMilestone = ref(false);
async function addMilestone(): Promise<void> {
  const { title, dueAt, criterion } = milestone.value;
  const column = props.board.columns[0];
  if (!title.trim() || !column || savingMilestone.value) return;
  savingMilestone.value = true;
  try {
    const { recordId } = await api.boards.quickCard({ columnId: column.id, title: title.trim(), dueAt: dueAt ? new Date(`${dueAt}T18:00:00`).toISOString() : null });
    if (criterion.trim()) {
      await api.saveRecordPage(recordId, `<p>${escapeHtml(criterion.trim())}</p>`).catch(() => { toast.error(tr('Веха добавлена, а критерий не сохранился — допишите его в карточке вехи')); });
    }
    milestone.value = { title: '', dueAt: '', criterion: '' };
    addingMilestone.value = false;
    changed();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось добавить веху'));
  } finally {
    savingMilestone.value = false;
  }
}

// ——— Запуск
const starting = ref(false);
async function start(): Promise<void> {
  if (starting.value) return;
  starting.value = true;
  try {
    await api.devProductReleases.start(props.board.id);
    toast.success(tr('Релиз в работе'));
    emit('started');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось запустить релиз'));
    // Пока собирали, релиз могли изменить или закрыть.
    await load();
  } finally {
    starting.value = false;
  }
}

const panel = 'scroll-mt-2 overflow-hidden rounded-lg border border-border bg-card outline-none';
const head = 'flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border bg-foreground/5 px-4 py-2.5';
const heading = 'text-xs font-semibold uppercase tracking-wide text-muted-foreground';
</script>

<template>
  <div ref="root" class="min-h-0 flex-1 overflow-y-auto pb-5 text-sm" data-test="release-builder">
    <div v-if="error" role="alert" class="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive">
      <span class="min-w-0 flex-1">{{ error }}</span>
      <Button type="button" size="sm" variant="ghost" @click="emit('back')">{{ tr('К списку релизов') }}</Button>
      <Button type="button" size="sm" variant="outline" @click="load">{{ tr('Повторить') }}</Button>
    </div>
    <p v-else-if="!release || !build || !volume" role="status" class="py-8 text-center text-muted-foreground">{{ tr('Открываем сборку релиза…') }}</p>
    <div v-else class="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_26rem]">
      <div class="flex min-w-0 flex-col gap-3 sm:gap-4">
        <header class="flex flex-wrap items-start gap-x-3 gap-y-2">
          <div class="min-w-0 flex-1 basis-60">
            <h3 class="break-words text-lg font-semibold">{{ releaseTitle(release) }} {{ tr('— сборка релиза') }}</h3>
            <p class="text-xs text-muted-foreground">{{ releaseSubtitle(release) }} · {{ tr(RELEASE_STATE[release.state].text) }}</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="ghost" data-test="build-back" @click="emit('back')">{{ tr('К списку релизов') }}</Button>
            <Button type="button" size="sm" variant="ghost" @click="emit('open-board')">{{ tr('Открыть доской') }}</Button>
            <Button v-if="mayEdit" type="button" variant="default" size="sm" data-test="build-to-start" @click="go('check')">{{ tr('Проверить и запустить') }}</Button>
          </div>
        </header>

        <ol class="grid gap-2 sm:grid-cols-5" :aria-label="tr('Шаги сборки')">
          <li v-for="(s, i) in steps" :key="s.key" class="min-w-0">
            <Button
              type="button" variant="outline" size="default" :aria-current="s.current ? 'step' : undefined" :data-test="`build-step-${s.key}`"
              class="flex h-full w-full items-center justify-start gap-x-3 gap-y-1 px-3 py-2 text-left font-normal whitespace-normal shadow-none motion-safe:active:translate-y-0 sm:flex-col sm:items-start sm:py-2.5"
              :class="s.current ? 'border-primary/30 bg-primary/10 hover:border-primary/40 hover:bg-primary/15' : 'border-border bg-card hover:bg-accent'"
              @click="go(s.key)"
            >
              <span class="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 max-sm:order-last">
                <span class="text-xs font-semibold uppercase tracking-wide text-muted-foreground max-sm:hidden">{{ tr('Шаг') }} {{ i + 1 }}</span>
                <DevTag small :tone="s.tag.tone">{{ s.tag.label }}</DevTag>
              </span>
              <span class="min-w-0 max-sm:flex-1"><span class="block font-medium"><span class="sm:hidden">{{ i + 1 }}. </span>{{ s.title }}</span>
                <span class="block break-words text-xs text-muted-foreground">{{ s.detail }}</span></span>
            </Button>
          </li>
        </ol>

        <section :class="panel" data-step="business" tabindex="-1" :aria-label="tr('Бизнес-задача')">
          <div :class="head">
            <h4 :class="heading">{{ tr('1 · Бизнес-задача') }}</h4>
            <span class="flex items-center gap-2 text-xs text-muted-foreground"><span class="max-sm:hidden">{{ tr('без неё релиз не запускается') }}</span>
              <Button v-if="mayEdit && editing !== 'business'" type="button" size="sm" variant="ghost" data-test="build-edit-business" @click="editing = 'business'">{{ release.why || release.audience || release.success ? tr('Изменить') : tr('Заполнить') }}</Button></span>
          </div>
          <div v-if="editing === 'business'" class="p-4">
            <DevReleaseForm part="business" :release="release" :version="release.version" :ends-on="release.endsOn" :goal="board.goal ?? null" :can-assign="manages" :saving="saving" @submit="save" @cancel="editing = null" />
          </div>
          <dl v-else class="divide-y divide-border">
            <div v-for="f in BUSINESS_FIELDS" :key="f.key" class="px-4 py-2.5">
              <dt>{{ tr(f.label) }}</dt>
              <dd class="whitespace-pre-line break-words text-muted-foreground">{{ release[f.key] ?? tr('не заполнено') }}</dd>
            </div>
          </dl>
        </section>

        <section :class="panel" data-step="terms" tabindex="-1" :aria-label="tr('Версия и срок')">
          <div :class="head">
            <h4 :class="heading">{{ tr('2 · Версия и срок') }}</h4>
            <Button v-if="mayEdit && editing !== 'terms'" type="button" size="sm" variant="ghost" data-test="build-edit-terms" @click="editing = 'terms'">{{ tr('Изменить') }}</Button>
          </div>
          <div v-if="editing === 'terms'" class="p-4">
            <DevReleaseForm part="terms" :release="release" :version="release.version" :ends-on="release.endsOn" :goal="null" :can-assign="manages" :saving="saving" @submit="save" @cancel="editing = null" />
          </div>
          <dl v-else class="divide-y divide-border">
            <div class="px-4 py-2.5"><dt>{{ release.version ? tr('Версия {v0}', { v0: release.version }) : tr('Версия не задана') }}</dt>
              <dd class="text-muted-foreground">{{ release.owner ? tr('ведёт {v0}{v1}', { v0: release.owner.name, v1: release.owner.active ? '' : tr(' — больше не работает, выберите другого') }) : tr('ответственный не назначен') }}</dd></div>
            <div class="px-4 py-2.5"><dt>{{ release.endsOn ? tr('Срок {v0}', { v0: dayWithYear(release.endsOn) }) : tr('Срок не задан') }}</dt>
              <dd class="text-muted-foreground">{{ build.capacity.after ? tr('старт после выпуска {v0}, {v1}', { v0: build.capacity.after, v1: shortDay(build.capacity.from, now) }) : tr('старт сразу') }}{{ build.capacity.workDays === null ? '' : tr(' · рабочих дней до срока: {v0}', { v0: build.capacity.workDays }) }}</dd></div>
          </dl>
        </section>

        <section :class="panel" data-step="tasks" tabindex="-1" :aria-label="tr('Состав')" data-test="build-tasks">
          <div :class="head">
            <h4 :class="heading">{{ tr('3 · Состав') }}{{ tasks.length ? ` · ${tasksText(tasks.length)}` : '' }}{{ volume.percent === null ? '' : ` · ${volume.headline}` }}</h4>
            <span class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span :class="volume.over && 'font-medium text-status-warning-fg'">{{ volume.spare }}</span>
              <Button v-if="groups.length" type="button" size="sm" variant="ghost" @click="opened = new Set(allOpen ? [] : groups.map((g) => g.key))">{{ allOpen ? tr('Свернуть все') : tr('Развернуть все') }}</Button>
              <DevReleaseAddTask :release-id="release.id" :release-name="release.name" @added="changed" @stale="changed" />
            </span>
          </div>
          <p v-if="!groups.length" class="px-4 py-6 text-center text-muted-foreground">{{ tr('Задач пока нет. Возьмите готовые из бэклога или найдите по номеру кнопкой «Добавить задачу».') }}</p>
          <div v-for="g in groups" :key="g.key" class="border-b border-border last:border-b-0" :data-test="`build-group-${g.key}`">
            <Button
              type="button" variant="ghost" size="default" :aria-expanded="opened.has(g.key)"
              class="flex h-auto w-full flex-wrap items-center justify-start gap-x-3 gap-y-1 rounded-none border-0 px-4 py-2.5 text-left font-normal whitespace-normal hover:bg-accent/50 focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
              @click="toggle(g.key)"
            >
              <component :is="opened.has(g.key) ? ChevronDown : ChevronRight" class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span class="min-w-0 flex-1 basis-48"><span class="block break-words">{{ g.title }}</span>
                <span class="block text-muted-foreground">{{ g.summary }}</span></span>
              <span class="text-xs text-muted-foreground max-sm:pl-7">{{ g.sprints || tr('не распределено') }}</span>
              <DevTag :tone="g.tag.tone">{{ g.tag.label }}</DevTag>
            </Button>
            <div v-if="opened.has(g.key)" class="border-t border-border bg-foreground/[0.02]">
              <template v-for="t in g.tasks" :key="t.id">
                <DevReleaseTaskRow
                  :task="t"
                  :product-name="release.productName"
                  :show-reason="false"
                  :transfer-count="t.part?.releaseTransferCount ?? t.releaseTransferCount ?? 0"
                  @open="emit('open-record', t.id)"
                >
                  <template #actions>
                    <DevReleaseEstimate v-if="t.estimate === null && !t.closed && t.part?.canChange" :record-id="t.id" :label="t.key" @saved="changed" />
                    <Button v-if="t.part?.canChange && !t.part.viaBoard" type="button" size="sm" variant="ghost" :disabled="removing !== null" :aria-label="tr('Убрать из релиза {v0}', { v0: t.key })" :data-test="`build-remove-${t.id}`" @click="remove(t)">{{ tr('Убрать') }}</Button>
                  </template>
                </DevReleaseTaskRow>
                <p v-if="!t.closed && t.part?.waits.length" class="-mt-2 border-b border-border px-4 pb-2.5 text-xs text-status-warning-fg sm:pl-15"> {{ tr('Ждёт') }} <template v-for="(w, i) in t.part.waits" :key="w.id">{{ i ? ', ' : '' }}<Button type="button" variant="link" size="xs" class="inline h-auto border-0 rounded p-0 text-left text-xs font-normal whitespace-normal text-current underline" @click="emit('open-record', w.id)">{{ w.key }} «{{ w.title }}»</Button></template>
                </p>
              </template>
            </div>
          </div>
        </section>

        <DevEpicsSection
          :release-id="release.id"
          :product-id="release.productId"
          :release-closed="false"
          :can-edit="mayEdit"
          :release-tasks="tasks"
          @open-record="emit('open-record', $event)"
          @changed="changed"
        />

        <section :class="panel" data-step="milestones" tabindex="-1" :aria-label="tr('Вехи')" data-test="build-milestones">
          <div :class="head">
            <h4 :class="heading">{{ tr('4 · Вехи') }}{{ build.milestones.length ? ` · ${build.milestones.length}` : '' }}</h4>
            <span class="flex items-center gap-2 text-xs text-muted-foreground"><span class="max-sm:hidden">{{ tr('точка с датой и критерием') }}</span>
              <Button v-if="canAddMilestone && !addingMilestone" type="button" size="sm" variant="ghost" data-test="build-add-milestone" @click="addingMilestone = true">{{ tr('Добавить веху') }}</Button></span>
          </div>
          <form v-if="addingMilestone" class="grid gap-3 border-b border-border p-4" data-test="build-milestone-form" @submit.prevent="addMilestone">
            <div class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
              <label class="grid gap-1 text-xs text-muted-foreground">{{ tr('Что будет готово') }} <Input v-model="milestone.title" class="h-8 text-sm text-foreground" maxlength="200" :placeholder="tr('Например: вход по коду работает на тесте')" data-test="build-milestone-title" /></label>
              <label class="grid gap-1 text-xs text-muted-foreground">{{ tr('К какому дню') }} <Input v-model="milestone.dueAt" type="date" class="h-8 text-sm text-foreground" :max="release.endsOn ?? undefined" data-test="build-milestone-due" /></label>
            </div>
            <label class="grid gap-1 text-xs text-muted-foreground">{{ tr('По чему увидим, что веха пройдена') }} <Input v-model="milestone.criterion" class="h-8 text-sm text-foreground" maxlength="300" data-test="build-milestone-criterion" /></label>
            <div class="flex gap-2">
              <Button type="submit" variant="default" size="sm" :disabled="!milestone.title.trim() || savingMilestone">{{ savingMilestone ? tr('Добавляем…') : tr('Добавить') }}</Button>
              <Button type="button" size="sm" variant="ghost" :disabled="savingMilestone" @click="addingMilestone = false">{{ tr('Отмена') }}</Button>
            </div>
          </form>
          <p v-if="!build.milestones.length && !addingMilestone" class="px-4 py-6 text-center text-muted-foreground">{{ tr('Вех пока нет. Хватит двух-трёх точек: что и к какому дню должно работать.') }}</p>
          <ul class="divide-y divide-border">
            <li v-for="m in build.milestones" :key="m.id">
              <Button
                type="button" variant="ghost" size="default"
                class="flex h-auto w-full items-center justify-start gap-3 rounded-none border-0 px-4 py-2.5 text-left font-normal whitespace-normal hover:bg-accent/50 focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
                @click="emit('open-record', m.id)"
              >
                <span class="min-w-0 flex-1"><span class="block break-words">{{ m.dueAt ? `${shortDay(m.dueAt, now)} · ` : '' }}{{ m.title }}</span>
                  <span class="line-clamp-2 break-words text-muted-foreground">{{ m.criterion ? tr('критерий: {v0}', { v0: m.criterion }) : tr('критерий не записан') }}</span></span>
                <DevTag :tone="m.closed ? 'success' : m.dueAt && release.endsOn && localDateInput(m.dueAt) > release.endsOn ? 'warning' : 'neutral'">
                  {{ m.closed ? tr('пройдена') : !m.dueAt ? tr('без даты') : release.endsOn && localDateInput(m.dueAt) > release.endsOn ? tr('позже срока') : release.endsOn === localDateInput(m.dueAt) ? tr('срок релиза') : tr('впереди') }}
                </DevTag>
              </Button>
            </li>
          </ul>
        </section>

        <div data-step="check" tabindex="-1" class="scroll-mt-2 outline-none">
          <DevReleaseStart v-if="mayEdit" step :release="release" :today="today" :starting="starting" :extra="checks" @start="start" @fix="fix" />
          <p v-else class="rounded-lg border border-border px-4 py-3 text-muted-foreground">{{ tr('Менять и запускать релиз может его ответственный или тот, кто управляет доской.') }}</p>
        </div>
      </div>

      <aside class="flex min-w-0 flex-col gap-3 sm:gap-4" :aria-label="tr('Ёмкость и бэклог')">
        <section :class="panel" :aria-label="tr('Ёмкость релиза')" data-test="build-capacity">
          <div :class="head"><h4 :class="heading">{{ tr('Ёмкость релиза') }}</h4></div>
          <div class="px-4 py-3">
            <p class="text-lg font-semibold tabular-nums">{{ volume.headline }}</p>
            <Progress
              v-if="volume.percent !== null" class="mt-2 h-1.5 bg-foreground/10" :class="volume.over ? '[&>*]:bg-status-warning-icon' : '[&>*]:bg-status-success-icon'"
              :model-value="volume.percent" :aria-label="tr('Занято {v0}% ёмкости', { v0: volume.percent })"
            />
            <p v-if="volume.spare" class="mt-2" :class="volume.over && 'font-medium text-status-warning-fg'">{{ volume.over ? tr('Объём {v0}: уберите задачи или сдвиньте срок.', { v0: volume.spare }) : tr('Есть {v0}.', { v0: volume.spare }) }}</p>
            <p v-if="forecast?.text" class="mt-1" :class="forecast.tone && FORECAST[forecast.tone]" data-test="build-forecast">{{ forecast.text }}.</p>
            <p v-for="note in volume.notes" :key="note" class="mt-1 text-xs text-muted-foreground">{{ note }}</p>
          </div>
        </section>
        <DevReleaseSuggestions
          v-if="suggestions" :release-id="release.id" :release-name="release.name" :product-name="release.productName" :data="suggestions"
          @added="changed" @estimated="changed" @open-record="emit('open-record', $event)"
        />
        <p v-else class="rounded-lg border border-border px-4 py-3 text-muted-foreground" :role="suggestError ? 'alert' : 'status'">{{ suggestError || tr('Смотрим бэклог продукта…') }}</p>
        <section :class="panel" :aria-label="tr('После запуска')">
          <div :class="head"><h4 :class="heading">{{ tr('После запуска') }}</h4></div>
          <dl class="divide-y divide-border">
            <div class="px-4 py-2.5"><dt>{{ tr('Состояние «в работе»') }}</dt><dd class="text-muted-foreground">{{ tr('всё, что добавят или уберут позже, видно как изменение после старта') }}</dd></div>
            <div class="px-4 py-2.5"><dt>{{ tr('Задачи в бэклоге') }}</dt><dd class="text-muted-foreground">{{ tr('остаются с меткой релиза, в спринт их берёт тимлид') }}</dd></div>
          </dl>
        </section>
      </aside>
    </div>
  </div>
</template>
