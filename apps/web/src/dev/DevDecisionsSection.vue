<script setup lang="ts">
// Журнал решений проекта (ADR) (GitLab #433): фильтрация по статусам, создание/замена/отмена,
// привязка задач/релиза/вики и импорт из существующей страницы вики без потери содержимого.
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { api, type WikiPageMeta } from '../api';
import type { DevDecisionItem, DevDecisionsCounts, DevDecisionStatus } from '../api/dev-decisions';
import type { ReleaseListItem } from '../api/dev-product-releases';
import {
  ArrowRightLeft, BookOpen, FileText, Link2, Loader2, Pencil, Plus, Upload, X,
} from '@/components/icons';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/sonner';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import type { DevTone } from './dev-tones';
import { dayWithYear } from './dev-dates';
import { t } from '@/i18n';

const props = defineProps<{
  projectId: number;
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'open-page', pageId: number): void;
}>();

const STATUS_META: Record<DevDecisionStatus, { label: string; tone: DevTone }> = {
  active: { label: t('Действует'), tone: 'success' },
  superseded: { label: t('Заменено'), tone: 'warning' },
  revoked: { label: t('Отменено'), tone: 'neutral' },
};

type FilterValue = '' | DevDecisionStatus;

const items = ref<DevDecisionItem[]>([]);
const allForSupersede = ref<DevDecisionItem[]>([]);
const counts = ref<DevDecisionsCounts>({ all: 0, active: 0, superseded: 0, revoked: 0 });
const canManage = ref(false);
const loading = ref(false);
const error = ref('');
const statusFilter = ref<FilterValue>('active');

const wikiPages = ref<WikiPageMeta[]>([]);
const releases = ref<ReleaseListItem[]>([]);

let loadGen = 0;
async function load(): Promise<void> {
  if (!api.devDecisions?.list) {
    items.value = [];
    counts.value = { all: 0, active: 0, superseded: 0, revoked: 0 };
    return;
  }
  const gen = ++loadGen;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.devDecisions.list({
      projectId: props.projectId,
      ...(statusFilter.value ? { status: statusFilter.value } : {}),
    });
    if (gen !== loadGen) return;
    items.value = res.items;
    counts.value = res.counts;
    canManage.value = res.canManage;
  } catch (e) {
    if (gen === loadGen) {
      error.value = e instanceof Error ? e.message : t('Не удалось загрузить журнал решений');
    }
  } finally {
    if (gen === loadGen) loading.value = false;
  }
}

watch([() => props.projectId, statusFilter], () => { void load(); }, { immediate: true });

const filterTabs = computed<Array<{ value: FilterValue; label: string; count: number }>>(() => [
  { value: 'active', label: t('Действующие'), count: counts.value.active },
  { value: 'superseded', label: t('Заменённые'), count: counts.value.superseded },
  { value: 'revoked', label: t('Отменённые'), count: counts.value.revoked },
  { value: '', label: t('Все'), count: counts.value.all },
]);

async function loadAuxiliary(): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  if (!wikiPages.value.length && api.boards?.wikiPages) {
    tasks.push(
      api.boards.wikiPages('wiki')
        .then((pages) => { wikiPages.value = pages.filter((p) => p.kind === 'page' && !p.archivedAt); })
        .catch(() => { wikiPages.value = []; }),
    );
  }
  if (!releases.value.length && api.devProductReleases?.list) {
    tasks.push(
      api.devProductReleases.list(props.projectId)
        .then((res) => { releases.value = res.items; })
        .catch(() => { releases.value = []; }),
    );
  }
  if (tasks.length) await Promise.all(tasks);
}

const releaseOptions = computed<Array<{ value: number | null; label: string }>>(() => [
  { value: null, label: t('Без релиза') },
  ...releases.value.map((r) => ({ value: r.id, label: r.version ? `${r.name} (${r.version})` : r.name })),
]);

const wikiOptions = computed<Array<{ value: number | null; label: string }>>(() => [
  { value: null, label: t('Без страницы вики') },
  ...wikiPages.value.map((p) => ({ value: p.id, label: p.title })),
]);

// --- Создание / редактирование решения ---
const formOpen = ref(false);
const editingId = ref<number | null>(null);
const saving = ref(false);
const formError = ref('');
const form = reactive<{
  title: string;
  decision: string;
  rationale: string;
  releaseId: number | null;
  wikiPageId: number | null;
}>({
  title: '',
  decision: '',
  rationale: '',
  releaseId: null,
  wikiPageId: null,
});

function openCreate(): void {
  editingId.value = null;
  form.title = '';
  form.decision = '';
  form.rationale = '';
  form.releaseId = null;
  form.wikiPageId = null;
  formError.value = '';
  formOpen.value = true;
  void loadAuxiliary();
}

function openEdit(d: DevDecisionItem): void {
  editingId.value = d.id;
  form.title = d.title;
  form.decision = d.decision;
  form.rationale = d.rationale;
  form.releaseId = d.releaseId;
  form.wikiPageId = d.wikiPageId;
  formError.value = '';
  formOpen.value = true;
  void loadAuxiliary();
}

async function submitForm(): Promise<void> {
  if (saving.value || !api.devDecisions) return;
  const title = form.title.trim();
  if (!title) {
    formError.value = t('Укажите заголовок решения');
    return;
  }
  saving.value = true;
  formError.value = '';
  try {
    if (editingId.value == null) {
      await api.devDecisions.create({
        projectId: props.projectId,
        title,
        decision: form.decision.trim(),
        rationale: form.rationale.trim(),
        releaseId: form.releaseId,
        wikiPageId: form.wikiPageId,
      });
      toast.success(t('Решение добавлено в журнал'));
    } else {
      await api.devDecisions.update(editingId.value, {
        title,
        decision: form.decision.trim(),
        rationale: form.rationale.trim(),
        releaseId: form.releaseId,
        wikiPageId: form.wikiPageId,
      });
      toast.success(t('Решение обновлено'));
    }
    formOpen.value = false;
    await load();
  } catch (e) {
    formError.value = e instanceof Error ? e.message : t('Не удалось сохранить решение');
  } finally {
    saving.value = false;
  }
}

// --- Замена / отмена решения ---
type SupersedeMode = 'new' | 'existing' | 'revoke';
const supersedeOpen = ref(false);
const supersedeTarget = ref<DevDecisionItem | null>(null);
const supersedeMode = ref<SupersedeMode>('new');
const supersedeById = ref<number | null>(null);
const supersedeNewTitle = ref('');
const supersedeNewDecision = ref('');
const supersedeNewRationale = ref('');
const superseding = ref(false);
const supersedeError = ref('');

const SUPERSEDE_MODE_OPTIONS: Array<{ value: SupersedeMode; label: string }> = [
  { value: 'new', label: t('Заменить новым решением') },
  { value: 'existing', label: t('Заменить существующим решением') },
  { value: 'revoke', label: t('Отменить решение') },
];

const supersedeExistingOptions = computed<Array<{ value: number | null; label: string }>>(() => [
  { value: null, label: t('Выберите решение…') },
  ...allForSupersede.value
    .filter((d) => d.id !== supersedeTarget.value?.id)
    .map((d) => ({ value: d.id, label: `ADR-${d.number}: ${d.title}` })),
]);

async function openSupersede(d: DevDecisionItem): Promise<void> {
  supersedeTarget.value = d;
  supersedeMode.value = 'new';
  supersedeById.value = null;
  supersedeNewTitle.value = '';
  supersedeNewDecision.value = '';
  supersedeNewRationale.value = '';
  supersedeError.value = '';
  supersedeOpen.value = true;
  if (api.devDecisions?.list) {
    try {
      const all = await api.devDecisions.list({ projectId: props.projectId });
      allForSupersede.value = all.items;
    } catch {
      allForSupersede.value = items.value;
    }
  }
}

async function submitSupersede(): Promise<void> {
  if (!supersedeTarget.value || superseding.value || !api.devDecisions) return;
  supersedeError.value = '';
  if (supersedeMode.value === 'new' && !supersedeNewTitle.value.trim()) {
    supersedeError.value = t('Укажите заголовок нового решения');
    return;
  }
  if (supersedeMode.value === 'existing' && supersedeById.value == null) {
    supersedeError.value = t('Выберите заменяющее решение');
    return;
  }
  superseding.value = true;
  try {
    if (supersedeMode.value === 'revoke') {
      await api.devDecisions.supersede(supersedeTarget.value.id, { status: 'revoked' });
      toast.success(t('ADR-{v0} отменено', { v0: supersedeTarget.value.number }));
    } else if (supersedeMode.value === 'new') {
      const res = await api.devDecisions.supersede(supersedeTarget.value.id, {
        status: 'superseded',
        newDecision: {
          title: supersedeNewTitle.value.trim(),
          decision: supersedeNewDecision.value.trim(),
          rationale: supersedeNewRationale.value.trim(),
        },
      });
      toast.success(
        res.replacement
          ? t('ADR-{v0} заменено на ADR-{v1}', { v0: supersedeTarget.value.number, v1: res.replacement.number })
          : t('Решение заменено'),
      );
    } else {
      await api.devDecisions.supersede(supersedeTarget.value.id, {
        status: 'superseded',
        supersededById: supersedeById.value,
      });
      toast.success(t('ADR-{v0} отмечено как заменённое', { v0: supersedeTarget.value.number }));
    }
    supersedeOpen.value = false;
    await load();
  } catch (e) {
    supersedeError.value = e instanceof Error ? e.message : t('Не удалось изменить статус решения');
  } finally {
    superseding.value = false;
  }
}

// --- Привязка задач ---
const linkOpen = ref(false);
const linkDecision = ref<DevDecisionItem | null>(null);
const linkQuery = ref('');
const linkSearching = ref(false);
const linkHits = ref<Array<{ id: number; title: string }>>([]);
const linkingId = ref<number | null>(null);

let linkTimer: ReturnType<typeof setTimeout> | null = null;
let linkSearchSeq = 0;

function cancelLinkSearch(): void {
  linkSearchSeq += 1;
  if (linkTimer != null) {
    clearTimeout(linkTimer);
    linkTimer = null;
  }
  linkSearching.value = false;
}

function openLinkTasks(d: DevDecisionItem): void {
  cancelLinkSearch();
  linkDecision.value = d;
  linkQuery.value = '';
  linkHits.value = [];
  linkOpen.value = true;
}

watch(linkOpen, (open) => {
  if (!open) {
    cancelLinkSearch();
    linkHits.value = [];
  }
});

onBeforeUnmount(() => {
  cancelLinkSearch();
});

function onLinkInput(): void {
  cancelLinkSearch();
  const q = linkQuery.value.trim();
  if (q.length < 2 || !api.search) {
    linkHits.value = [];
    return;
  }
  const seq = linkSearchSeq;
  const decisionId = linkDecision.value?.id ?? null;
  linkTimer = setTimeout(async () => {
    linkTimer = null;
    if (seq !== linkSearchSeq || !linkOpen.value) return;
    linkSearching.value = true;
    try {
      const hits = await api.search(q);
      if (seq !== linkSearchSeq || !linkOpen.value || linkDecision.value?.id !== decisionId) return;
      const linked = new Set(linkDecision.value?.records.map((r) => r.id) ?? []);
      linkHits.value = hits
        .filter((h) => h.objectTypeKey === 'task' && !linked.has(h.id))
        .slice(0, 12)
        .map((h) => ({ id: h.id, title: h.title }));
    } catch {
      if (seq !== linkSearchSeq) return;
      linkHits.value = [];
    } finally {
      if (seq === linkSearchSeq) linkSearching.value = false;
    }
  }, 200);
}

async function attachTask(recordId: number): Promise<void> {
  if (!linkDecision.value || linkingId.value != null || !api.devDecisions) return;
  linkingId.value = recordId;
  try {
    const updated = await api.devDecisions.linkRecords(linkDecision.value.id, [recordId]);
    linkDecision.value = updated;
    linkHits.value = linkHits.value.filter((h) => h.id !== recordId);
    toast.success(t('Задача привязана к решению'));
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось привязать задачу'));
  } finally {
    linkingId.value = null;
  }
}

async function detachTask(decision: DevDecisionItem, recordId: number): Promise<void> {
  if (!api.devDecisions) return;
  try {
    await api.devDecisions.unlinkRecord(decision.id, recordId);
    toast.success(t('Задача отвязана от решения'));
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось отвязать задачу'));
  }
}

// --- Импорт из вики ---
const importOpen = ref(false);
const importWikiPageId = ref<number | null>(null);
const importing = ref(false);
const importError = ref('');

function openImportWiki(): void {
  importWikiPageId.value = null;
  importError.value = '';
  importOpen.value = true;
  void loadAuxiliary();
}

async function submitImportWiki(): Promise<void> {
  if (importWikiPageId.value == null || importing.value || !api.devDecisions) return;
  importing.value = true;
  importError.value = '';
  try {
    const res = await api.devDecisions.importWiki(props.projectId, importWikiPageId.value);
    toast.success(t('Импортировано решений из вики: {v0}', { v0: res.count }));
    importOpen.value = false;
    statusFilter.value = 'active';
    await load();
  } catch (e) {
    importError.value = e instanceof Error ? e.message : t('Не удалось импортировать решения из вики');
  } finally {
    importing.value = false;
  }
}
</script>

<template>
  <Card class="overflow-hidden" data-test="dev-decisions-section">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/60 bg-muted/50 px-4 py-2 text-xs text-muted-foreground">
      <div class="flex min-w-0 grow items-center gap-2">
        <BookOpen class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <h2 class="truncate text-xs font-semibold uppercase tracking-wide"> {{ t('Журнал решений (ADR)') }}<template v-if="counts.all"> · {{ counts.all }}</template>
        </h2>
      </div>
      <div v-if="canManage" class="flex flex-wrap items-center gap-1.5">
        <Button type="button" size="sm" variant="outline" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" data-test="decision-import-btn" @click="openImportWiki">
          <Upload class="size-3.5" aria-hidden="true" /> {{ t('Из вики') }} </Button>
        <Button type="button" size="sm" variant="default" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" data-test="decision-create-btn" @click="openCreate">
          <Plus class="size-3.5" aria-hidden="true" /> {{ t('Новое решение') }} </Button>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-1.5 border-b border-border/60 px-4 py-2" role="group" :aria-label="t('Фильтр решений по статусу')">
      <Button
        v-for="tab in filterTabs"
        :key="tab.value || 'all'"
        type="button"
        variant="outline"
        size="xs"
        :selected="statusFilter === tab.value"
        :aria-pressed="statusFilter === tab.value"
        :data-test="`decision-filter-${tab.value || 'all'}`"
        class="h-auto min-h-7 gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium shadow-none motion-safe:active:translate-y-0"
        :class="statusFilter === tab.value ? '' : 'text-muted-foreground hover:text-foreground'"
        @click="statusFilter = tab.value"
      >
        <span>{{ tab.label }}</span>
        <span class="tabular-nums opacity-80">{{ tab.count }}</span>
      </Button>
    </div>

    <Banner v-if="error" tone="danger" class="m-4">
      {{ error }}
      <template #actions>
        <Button type="button" size="sm" variant="destructive-soft" @click="load">{{ t('Повторить') }}</Button>
      </template>
    </Banner>
    <div v-else-if="loading && !items.length" class="flex items-center gap-2 px-4 py-5 text-xs text-muted-foreground">
      <Loader2 class="size-3.5 animate-spin" aria-hidden="true" /> {{ t('Загружаем журнал решений…') }} </div>
    <p v-else-if="!items.length" class="px-4 py-5 text-sm text-muted-foreground" data-test="decisions-empty">
      {{ statusFilter === 'active'
        ? t('Действующих решений пока нет. Зафиксируйте архитектурное или продуктовое решение или импортируйте из вики.')
        : t('В выбранном статусе решений нет.') }}
    </p>

    <ul v-else class="divide-y divide-border/60">
      <li
        v-for="d in items"
        :key="d.id"
        class="px-4 py-3 text-sm"
        :data-test="`decision-item-${d.id}`"
      >
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div class="min-w-0 flex-1 basis-60">
            <div class="flex flex-wrap items-center gap-2">
              <span class="rounded border border-border bg-muted px-1.5 py-0.5 text-xs font-semibold tabular-nums text-foreground">
                ADR-{{ d.number }}
              </span>
              <h3 class="break-words font-semibold text-foreground">{{ d.title }}</h3>
              <DevTag small :tone="STATUS_META[d.status].tone" :data-test="`decision-status-${d.id}`">
                {{ STATUS_META[d.status].label }}
              </DevTag>
            </div>
            <p class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
              <span>{{ dayWithYear(d.decidedAt.slice(0, 10)) }}</span>
              <span v-if="d.decidedByName">· {{ d.decidedByName }}</span>
              <span v-if="d.release">{{ t('· Релиз:') }} {{ d.release.version ?? d.release.name }}</span>
              <Button
                v-if="d.wikiPage"
                type="button"
                variant="link"
                size="xs"
                class="h-auto min-h-6 gap-1 whitespace-normal p-0 text-left text-xs font-normal [&_svg:not(.v5b-glass-icon)]:size-3"
                :data-test="`decision-wiki-link-${d.id}`"
                @click="emit('open-page', d.wikiPage.id)"
              >
                <FileText class="size-3 shrink-0" aria-hidden="true" /> {{ d.wikiPage.title }}
              </Button>
            </p>
            <p v-if="d.supersededBy" class="mt-1 text-xs text-status-warning-fg" :data-test="`decision-superseded-by-${d.id}`"> {{ t('Заменено на ADR-') }}{{ d.supersededBy.number }}: {{ d.supersededBy.title }}
            </p>
          </div>

          <div v-if="canManage" class="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
              :data-test="`decision-link-btn-${d.id}`"
              @click="openLinkTasks(d)"
            >
              <Link2 class="size-3.5" aria-hidden="true" /> {{ t('Задачи') }} </Button>
            <Button
              v-if="d.status === 'active'"
              type="button"
              size="sm"
              variant="outline"
              class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
              :data-test="`decision-supersede-btn-${d.id}`"
              @click="openSupersede(d)"
            >
              <ArrowRightLeft class="size-3.5" aria-hidden="true" /> {{ t('Заменить') }} </Button>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
              :aria-label="t('Редактировать решение')"
              :title="t('Редактировать решение')"
              :data-test="`decision-edit-btn-${d.id}`"
              @click="openEdit(d)"
            >
              <Pencil class="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>

        <div v-if="d.decision || d.rationale" class="mt-2.5 grid gap-2 text-xs sm:grid-cols-2">
          <div v-if="d.decision" class="rounded-md border border-border/70 bg-muted/20 px-3 py-2">
            <p class="font-medium text-muted-foreground">{{ t('Решение') }}</p>
            <p class="mt-1 whitespace-pre-line break-words text-foreground">{{ d.decision }}</p>
          </div>
          <div v-if="d.rationale" class="rounded-md border border-border/70 bg-muted/20 px-3 py-2">
            <p class="font-medium text-muted-foreground">{{ t('Обоснование') }}</p>
            <p class="mt-1 whitespace-pre-line break-words text-foreground">{{ d.rationale }}</p>
          </div>
        </div>

        <div v-if="d.records.length" class="mt-2.5 flex flex-wrap items-center gap-1.5">
          <span
            v-for="rec in d.records"
            :key="rec.id"
            class="inline-flex min-h-6 items-center gap-1 rounded-full border border-border bg-muted/40 pl-2 pr-1 text-xs"
          >
            <Button
              type="button"
              variant="link"
              size="xs"
              class="inline-block h-auto max-w-52 truncate p-0 text-left text-xs font-medium text-foreground hover:text-primary"
              :data-test="`decision-record-open-${rec.id}`"
              @click="emit('open-record', rec.id)"
            >
              <span class="mr-1 tabular-nums text-muted-foreground">{{ rec.key }}</span>{{ rec.title }}
            </Button>
            <Button
              v-if="canManage"
              type="button"
              variant="ghost"
              size="icon-xs"
              class="size-6 shrink-0 rounded-full text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
              :aria-label="t('Отвязать задачу {v0}', { v0: rec.key })"
              :title="t('Отвязать задачу')"
              @click="detachTask(d, rec.id)"
            >
              <X class="size-3" aria-hidden="true" />
            </Button>
          </span>
        </div>
      </li>
    </ul>

    <!-- Диалог создания / редактирования решения -->
    <Dialog v-model:open="formOpen">
      <DialogContent class="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{{ editingId == null ? t('Новое решение проекта (ADR)') : t('Редактировать решение') }}</DialogTitle>
        </DialogHeader>
        <form class="grid gap-3 text-sm" @submit.prevent="submitForm">
          <Banner v-if="formError" tone="danger">{{ formError }}</Banner>
          <label class="grid gap-1 text-xs text-muted-foreground">
            {{ t('Заголовок решения') }}
            <Input
              v-model="form.title"
              maxlength="300"
              :placeholder="t('Например: Храним сессии в PostgreSQL вместо Redis')"
              class="text-sm text-foreground"
              data-test="decision-title-input"
            />
          </label>
          <label class="grid gap-1 text-xs text-muted-foreground"> {{ t('Что решили') }} <Textarea
              v-model="form.decision"
              rows="3"
              maxlength="10000"
              :placeholder="t('Конкретное техническое или продуктовое решение')"
              class="text-sm text-foreground"
              data-test="decision-body-input"
            />
          </label>
          <label class="grid gap-1 text-xs text-muted-foreground"> {{ t('Обоснование (почему выбрали этот вариант)') }} <Textarea
              v-model="form.rationale"
              rows="3"
              maxlength="10000"
              :placeholder="t('Контекст, альтернативы, плюсы и ограничения')"
              class="text-sm text-foreground"
              data-test="decision-rationale-input"
            />
          </label>
          <div class="grid gap-3 sm:grid-cols-2">
            <div class="grid gap-1 text-xs text-muted-foreground">
              <span>{{ t('Релиз (необязательно)') }}</span>
              <DevSelect
                v-model="form.releaseId"
                :options="releaseOptions"
                :aria-label="t('Связанный релиз')"
                class="h-9"
                data-test="decision-release-select"
              />
            </div>
            <div class="grid gap-1 text-xs text-muted-foreground">
              <span>{{ t('Страница вики (необязательно)') }}</span>
              <DevSelect
                v-model="form.wikiPageId"
                :options="wikiOptions"
                :aria-label="t('Связанная страница вики')"
                class="h-9"
                data-test="decision-wiki-select"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" size="default" :disabled="saving" @click="formOpen = false">{{ t('Отмена') }}</Button>
            <Button type="submit" variant="default" size="default" :disabled="saving || !form.title.trim()" data-test="decision-submit-btn">
              {{ saving ? t('Сохраняем…') : (editingId == null ? t('Зафиксировать') : t('Сохранить')) }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <!-- Диалог замены / отмены решения -->
    <Dialog v-model:open="supersedeOpen">
      <DialogContent class="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{{ t('Изменить статус ADR-') }}{{ supersedeTarget?.number }}</DialogTitle>
        </DialogHeader>
        <div class="grid gap-3 text-sm">
          <Banner v-if="supersedeError" tone="danger">{{ supersedeError }}</Banner>
          <div class="grid gap-1 text-xs text-muted-foreground">
            <span>{{ t('Действие') }}</span>
            <DevSelect
              v-model="supersedeMode"
              :options="SUPERSEDE_MODE_OPTIONS"
              :aria-label="t('Способ замены или отмены решения')"
              class="h-9"
              data-test="decision-supersede-mode"
            />
          </div>
          <template v-if="supersedeMode === 'new'">
            <label class="grid gap-1 text-xs text-muted-foreground"> {{ t('Заголовок нового решения') }} <Input
                v-model="supersedeNewTitle"
                maxlength="300"
                class="text-sm text-foreground"
                data-test="decision-supersede-title"
              />
            </label>
            <label class="grid gap-1 text-xs text-muted-foreground"> {{ t('Новое решение') }} <Textarea
                v-model="supersedeNewDecision"
                rows="3"
                class="text-sm text-foreground"
                data-test="decision-supersede-body"
              />
            </label>
            <label class="grid gap-1 text-xs text-muted-foreground"> {{ t('Обоснование') }} <Textarea
                v-model="supersedeNewRationale"
                rows="2"
                class="text-sm text-foreground"
              />
            </label>
          </template>
          <div v-else-if="supersedeMode === 'existing'" class="grid gap-1 text-xs text-muted-foreground">
            <span>{{ t('Заменяющее решение') }}</span>
            <DevSelect
              v-model="supersedeById"
              :options="supersedeExistingOptions"
              :aria-label="t('Выбор заменяющего решения')"
              class="h-9"
              data-test="decision-supersede-existing"
            />
          </div>
          <p v-else class="text-xs text-muted-foreground"> {{ t('Решение останется в истории журнала со статусом «Отменено».') }} </p>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" size="default" :disabled="superseding" @click="supersedeOpen = false">{{ t('Отмена') }}</Button>
          <Button type="button" variant="default" size="default" :disabled="superseding" data-test="decision-supersede-submit" @click="submitSupersede">
            {{ superseding ? t('Сохраняем…') : t('Подтвердить') }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- Диалог привязки задач -->
    <Dialog v-model:open="linkOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ t('Привязать задачи к ADR-') }}{{ linkDecision?.number }}</DialogTitle>
        </DialogHeader>
        <div class="grid gap-3 text-sm">
          <label class="grid gap-1 text-xs text-muted-foreground"> {{ t('Поиск задачи') }} <Input
              v-model="linkQuery"
              :placeholder="t('Название или номер задачи…')"
              class="text-sm text-foreground"
              data-test="decision-link-search"
              @input="onLinkInput"
            />
          </label>
          <div v-if="linkSearching" class="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 class="size-3.5 animate-spin" aria-hidden="true" /> {{ t('Ищем задачи…') }} </div>
          <ul v-else-if="linkHits.length" class="max-h-56 divide-y divide-border overflow-y-auto rounded-md border border-border">
            <li v-for="hit in linkHits" :key="hit.id" class="flex items-center gap-2 px-3 py-2 text-xs">
              <span class="min-w-0 flex-1 truncate">#{{ hit.id }} {{ hit.title }}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                :disabled="linkingId === hit.id"
                :data-test="`decision-link-pick-${hit.id}`"
                @click="attachTask(hit.id)"
              >{{ t('Привязать') }}</Button>
            </li>
          </ul>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" size="default" @click="linkOpen = false">{{ t('Готово') }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <!-- Диалог импорта из вики -->
    <Dialog v-model:open="importOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ t('Импорт решений из вики') }}</DialogTitle>
        </DialogHeader>
        <div class="grid gap-3 text-sm">
          <p class="text-xs text-muted-foreground">
            {{ t('Заголовки и абзацы выбранной страницы будут разобраны в отдельные записи ADR без потери текста и со ссылкой на исходную страницу.') }}
          </p>
          <Banner v-if="importError" tone="danger">{{ importError }}</Banner>
          <div class="grid gap-1 text-xs text-muted-foreground">
            <span>{{ t('Страница вики') }}</span>
            <DevSelect
              v-model="importWikiPageId"
              :options="wikiOptions"
              :aria-label="t('Страница вики для импорта')"
              class="h-9"
              data-test="decision-import-wiki-select"
            />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" size="default" :disabled="importing" @click="importOpen = false">{{ t('Отмена') }}</Button>
          <Button
            type="button"
            variant="default"
            size="default"
            :disabled="importing || importWikiPageId == null"
            data-test="decision-import-submit"
            @click="submitImportWiki"
          >
            {{ importing ? t('Импортируем…') : t('Импортировать') }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </Card>
</template>
