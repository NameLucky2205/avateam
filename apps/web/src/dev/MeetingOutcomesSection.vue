<script setup lang="ts">
// Повестка по направлениям, решения и поручения совещаний (GitLab #436):
// - режим совещания (meetingId): CRUD повестки и итогов + 1-клик перенос в задачу/ADR;
// - режим проекта (projectId): сводка ТОЛЬКО материалов этого проекта для DevOverview.vue.
import { computed, reactive, ref, watch } from 'vue';
import { api } from '../api';
import type {
  MeetingAgendaDomain,
  MeetingAgendaItem,
  MeetingOutcomeItem,
  MeetingOutcomeKind,
  MeetingOutcomesBundle,
  ProjectMeetingItemsResult,
} from '../api/meeting-outcomes';
import type { Person } from '../lib/people';
import {
  ArrowUpRight,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  ListChecks,
  Loader2,
  Plus,
  Trash2,
} from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/sonner';
import DevSelect from './DevSelect.vue';
import DevTag from './DevTag.vue';
import { dayWithYear } from './dev-dates';
import { t } from '@/i18n';

const props = defineProps<{
  meetingId?: number | null;
  projectId?: number | null;
  users?: readonly Person[];
}>();

const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'changed'): void;
}>();

const isMeetingMode = computed(() => props.meetingId != null);

const DOMAIN_OPTIONS: ReadonlyArray<{ value: MeetingAgendaDomain; label: string }> = [
  { value: 'project', label: t('Проекты') },
  { value: 'sales', label: t('Продажи') },
  { value: 'support', label: t('Поддержка') },
];

const KIND_OPTIONS: ReadonlyArray<{ value: MeetingOutcomeKind; label: string }> = [
  { value: 'action_item', label: t('Поручение') },
  { value: 'decision', label: t('Решение') },
];

const DOMAIN_LABELS: Record<MeetingAgendaDomain, string> = {
  project: t('Проекты'),
  sales: t('Продажи'),
  support: t('Поддержка'),
};

const bundle = ref<MeetingOutcomesBundle | null>(null);
const projectBundle = ref<ProjectMeetingItemsResult | null>(null);
const projects = ref<Array<{ id: number; title: string }>>([]);
const loading = ref(false);
const error = ref('');
const activeDomain = ref<MeetingAgendaDomain>('project');
const projectTab = ref<'action_item' | 'decision' | 'agenda'>('action_item');

const agendaFormOpen = ref(false);
const outcomeFormOpen = ref(false);
const busyId = ref<string | null>(null);

const agendaDraft = reactive<{
  domain: MeetingAgendaDomain;
  projectId: number | null;
  title: string;
  notes: string;
}>({
  domain: 'project',
  projectId: null,
  title: '',
  notes: '',
});

const outcomeDraft = reactive<{
  kind: MeetingOutcomeKind;
  agendaItemId: number | null;
  projectId: number | null;
  title: string;
  assigneeId: number | null;
  dueDate: string;
}>({
  kind: 'action_item',
  agendaItemId: null,
  projectId: null,
  title: '',
  assigneeId: null,
  dueDate: '',
});

let loadGen = 0;

async function loadProjectsIfNeeded(): Promise<void> {
  if (!isMeetingMode.value || projects.value.length > 0 || !api.devProjects?.overview) return;
  try {
    const ov = await api.devProjects.overview();
    projects.value = (ov.projects ?? [])
      .filter((p) => !p.finished)
      .map((p) => ({ id: p.id, title: p.title }));
  } catch {
    projects.value = [];
  }
}

async function load(): Promise<void> {
  const gen = ++loadGen;
  error.value = '';

  if (props.meetingId != null) {
    if (!api.meetingOutcomes?.list) {
      bundle.value = null;
      return;
    }
    loading.value = true;
    void loadProjectsIfNeeded();
    try {
      const data = await api.meetingOutcomes.list(props.meetingId);
      if (gen === loadGen) bundle.value = data;
    } catch (e) {
      if (gen === loadGen) {
        error.value = e instanceof Error ? e.message : t('Не удалось загрузить материалы совещания');
      }
    } finally {
      if (gen === loadGen) loading.value = false;
    }
    return;
  }

  if (props.projectId != null) {
    if (!api.meetingOutcomes?.projectItems) {
      projectBundle.value = null;
      return;
    }
    loading.value = true;
    try {
      const data = await api.meetingOutcomes.projectItems(props.projectId);
      if (gen === loadGen) {
        projectBundle.value = data;
        if (data.actionItems.length === 0 && data.decisions.length > 0) {
          projectTab.value = 'decision';
        } else if (data.actionItems.length === 0 && data.decisions.length === 0 && data.agendaItems.length > 0) {
          projectTab.value = 'agenda';
        }
      }
    } catch (e) {
      if (gen === loadGen) {
        error.value = e instanceof Error ? e.message : t('Не удалось загрузить итоги совещаний по проекту');
      }
    } finally {
      if (gen === loadGen) loading.value = false;
    }
  }
}

watch([() => props.meetingId, () => props.projectId], () => { void load(); }, { immediate: true });

const projectOptions = computed<Array<{ value: number | null; label: string }>>(() => [
  { value: null, label: t('Без проекта') },
  ...projects.value.map((p) => ({ value: p.id, label: p.title })),
]);

const agendaSelectOptions = computed<Array<{ value: number | null; label: string }>>(() => [
  { value: null, label: t('Без пункта повестки') },
  ...(bundle.value?.agendaItems ?? []).map((a) => ({
    value: a.id,
    label: `${DOMAIN_LABELS[a.domain]}: ${a.title}`,
  })),
]);

const assigneeOptions = computed<Array<{ value: number | null; label: string }>>(() => [
  { value: null, label: t('Исполнитель не выбран') },
  ...(props.users ?? []).map((u) => ({ value: u.id, label: u.name })),
]);

const domainAgendaItems = computed<MeetingAgendaItem[]>(() =>
  bundle.value?.groupedAgenda[activeDomain.value] ?? [],
);

const projectTotalCount = computed(() => {
  const pb = projectBundle.value;
  if (!pb) return 0;
  return pb.actionItems.length + pb.decisions.length + pb.agendaItems.length;
});

async function submitAgenda(): Promise<void> {
  if (props.meetingId == null || !agendaDraft.title.trim() || busyId.value) return;
  busyId.value = 'agenda:create';
  try {
    await api.meetingOutcomes.createAgenda(props.meetingId, {
      domain: agendaDraft.domain,
      projectId: agendaDraft.projectId,
      title: agendaDraft.title.trim(),
      notes: agendaDraft.notes.trim(),
    });
    activeDomain.value = agendaDraft.domain;
    agendaDraft.title = '';
    agendaDraft.notes = '';
    agendaFormOpen.value = false;
    toast.success(t('Пункт повестки добавлен'));
    await load();
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось добавить пункт повестки'));
  } finally {
    busyId.value = null;
  }
}

async function removeAgenda(itemId: number): Promise<void> {
  if (busyId.value) return;
  busyId.value = `agenda:del:${itemId}`;
  try {
    await api.meetingOutcomes.deleteAgenda(itemId);
    toast.success(t('Пункт повестки удалён'));
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить пункт повестки'));
  } finally {
    busyId.value = null;
  }
}

async function submitOutcome(): Promise<void> {
  if (props.meetingId == null || !outcomeDraft.title.trim() || busyId.value) return;
  busyId.value = 'outcome:create';
  try {
    await api.meetingOutcomes.createOutcome(props.meetingId, {
      kind: outcomeDraft.kind,
      agendaItemId: outcomeDraft.agendaItemId,
      projectId: outcomeDraft.projectId,
      title: outcomeDraft.title.trim(),
      assigneeId: outcomeDraft.assigneeId,
      dueAt: outcomeDraft.dueDate ? `${outcomeDraft.dueDate}T12:00:00.000Z` : null,
    });
    outcomeDraft.title = '';
    outcomeDraft.dueDate = '';
    outcomeFormOpen.value = false;
    toast.success(outcomeDraft.kind === 'decision' ? t('Решение добавлено') : t('Поручение добавлено'));
    await load();
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить итог совещания'));
  } finally {
    busyId.value = null;
  }
}

async function removeOutcome(outcomeId: number): Promise<void> {
  if (busyId.value) return;
  busyId.value = `outcome:del:${outcomeId}`;
  try {
    await api.meetingOutcomes.deleteOutcome(outcomeId);
    toast.success(t('Запись удалена'));
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить запись'));
  } finally {
    busyId.value = null;
  }
}

async function promoteTask(outcome: MeetingOutcomeItem): Promise<void> {
  if (busyId.value) return;
  busyId.value = `task:${outcome.id}`;
  try {
    const res = await api.meetingOutcomes.promoteToTask(outcome.id);
    toast.success(res.alreadyCreated ? t('Задача уже создана ранее') : t('Задача создана в «Разборе»'));
    await load();
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось создать задачу'));
  } finally {
    busyId.value = null;
  }
}

async function promoteDecision(outcome: MeetingOutcomeItem): Promise<void> {
  if (busyId.value) return;
  busyId.value = `decision:${outcome.id}`;
  try {
    const res = await api.meetingOutcomes.promoteToDecision(outcome.id);
    toast.success(res.alreadyCreated ? t('Решение уже перенесено в журнал ADR') : t('Решение добавлено в журнал ADR'));
    await load();
    emit('changed');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось перенести решение в журнал ADR'));
  } finally {
    busyId.value = null;
  }
}
</script>

<template>
  <!-- Режим карточки совещания -->
  <Card v-if="isMeetingMode" class="overflow-hidden" data-test="meeting-outcomes-section">
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/50 px-4 py-2.5">
      <div class="flex items-center gap-2">
        <ListChecks class="size-4 text-muted-foreground" aria-hidden="true" />
        <h3 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Повестка, решения и поручения') }} </h3>
      </div>
      <div v-if="bundle?.canManage" class="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          class="min-h-7 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
          data-test="meeting-add-agenda-btn"
          @click="agendaFormOpen = !agendaFormOpen"
        >
          <Plus class="size-3.5" aria-hidden="true" /> {{ t('Пункт повестки') }} </Button>
        <Button
          type="button"
          size="sm"
          variant="default"
          class="min-h-7 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
          data-test="meeting-add-outcome-btn"
          @click="outcomeFormOpen = !outcomeFormOpen"
        >
          <Plus class="size-3.5" aria-hidden="true" /> {{ t('Решение / поручение') }} </Button>
      </div>
    </div>

    <div class="space-y-4 p-4">
      <p v-if="error" role="alert" class="rounded-md border border-status-danger-border bg-status-danger-bg px-3 py-2 text-xs text-status-danger-fg">
        {{ error }}
      </p>
      <div v-else-if="loading && !bundle" class="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 class="size-4 animate-spin" aria-hidden="true" /> {{ t('Загружаем материалы совещания…') }} </div>

      <template v-else-if="bundle">
        <!-- Повестка по направлениям -->
        <section class="space-y-2.5" :aria-label="t('Повестка совещания')">
          <div class="flex flex-wrap items-center gap-1.5" role="tablist" :aria-label="t('Направления повестки')">
            <Button
              v-for="d in DOMAIN_OPTIONS"
              :key="d.value"
              type="button"
              variant="outline"
              size="xs"
              role="tab"
              :selected="activeDomain === d.value"
              :aria-selected="activeDomain === d.value"
              :data-test="`meeting-domain-${d.value}`"
              class="h-auto min-h-7 gap-1.5 rounded-full px-3 py-1 text-xs font-medium shadow-none motion-safe:active:translate-y-0"
              :class="activeDomain === d.value ? '' : 'border-border bg-muted/40 text-foreground hover:bg-muted'"
              @click="activeDomain = d.value"
            >
              <span>{{ d.label }}</span>
              <span class="tabular-nums opacity-75">{{ bundle.groupedAgenda[d.value].length }}</span>
            </Button>
          </div>

          <form
            v-if="agendaFormOpen && bundle.canManage"
            class="space-y-2 rounded-lg border border-border bg-muted/30 p-3"
            data-test="meeting-agenda-form"
            @submit.prevent="submitAgenda"
          >
            <div class="grid gap-2 sm:grid-cols-2">
              <DevSelect
                v-model="agendaDraft.domain"
                :options="DOMAIN_OPTIONS"
                :aria-label="t('Направление повестки')"
                class="h-8 border-control bg-background text-xs"
              />
              <DevSelect
                v-model="agendaDraft.projectId"
                :options="projectOptions"
                :aria-label="t('Проект')"
                class="h-8 border-control bg-background text-xs"
              />
            </div>
            <Input
              v-model="agendaDraft.title"
              :placeholder="t('Тема обсуждения…')"
              maxlength="300"
              class="h-8 text-sm"
              data-test="meeting-agenda-title"
            />
            <Textarea
              v-model="agendaDraft.notes"
              :placeholder="t('Краткие заметки или контекст (необязательно)…')"
              rows="2"
              class="text-xs"
            />
            <div class="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" class="min-h-7 text-xs" @click="agendaFormOpen = false"> {{ t('Отмена') }} </Button>
              <Button
                type="submit"
                variant="default"
                size="sm"
                class="min-h-7 text-xs"
                :disabled="!agendaDraft.title.trim() || busyId === 'agenda:create'"
              > {{ t('Добавить пункт') }} </Button>
            </div>
          </form>

          <ul v-if="domainAgendaItems.length" class="divide-y divide-border/60 rounded-lg border border-border">
            <li
              v-for="item in domainAgendaItems"
              :key="item.id"
              class="flex items-start justify-between gap-2 px-3 py-2 text-sm"
              :data-test="`meeting-agenda-item-${item.id}`"
            >
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="font-medium text-foreground">{{ item.title }}</span>
                  <DevTag v-if="item.projectName" small tone="neutral">{{ item.projectName }}</DevTag>
                </div>
                <p v-if="item.notes" class="mt-0.5 whitespace-pre-line text-xs text-muted-foreground">
                  {{ item.notes }}
                </p>
              </div>
              <Button
                v-if="bundle.canManage"
                type="button"
                variant="ghost"
                size="icon-xs"
                class="shrink-0 text-muted-foreground hover:text-destructive [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :aria-label="t('Удалить пункт повестки')"
                :disabled="busyId === `agenda:del:${item.id}`"
                @click="removeAgenda(item.id)"
              >
                <Trash2 class="size-3.5" aria-hidden="true" />
              </Button>
            </li>
          </ul>
          <p v-else class="text-xs text-muted-foreground"> {{ t('В разделе «') }}{{ DOMAIN_LABELS[activeDomain] }}{{ t('» пунктов повестки пока нет.') }} </p>
        </section>

        <!-- Итоги: решения и поручения -->
        <section class="space-y-2.5 border-t border-border/60 pt-3" :aria-label="t('Решения и поручения')">
          <h4 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Решения и поручения (') }}{{ bundle.outcomes.length }})
          </h4>

          <form
            v-if="outcomeFormOpen && bundle.canManage"
            class="space-y-2 rounded-lg border border-border bg-muted/30 p-3"
            data-test="meeting-outcome-form"
            @submit.prevent="submitOutcome"
          >
            <div class="grid gap-2 sm:grid-cols-2">
              <DevSelect
                v-model="outcomeDraft.kind"
                :options="KIND_OPTIONS"
                :aria-label="t('Тип итога')"
                class="h-8 border-control bg-background text-xs"
              />
              <DevSelect
                v-model="outcomeDraft.projectId"
                :options="projectOptions"
                :aria-label="t('Проект')"
                class="h-8 border-control bg-background text-xs"
              />
            </div>
            <Input
              v-model="outcomeDraft.title"
              :placeholder="outcomeDraft.kind === 'decision' ? t('Принятое решение…') : t('Что нужно сделать…')"
              maxlength="300"
              class="h-8 text-sm"
              data-test="meeting-outcome-title"
            />
            <div class="grid gap-2 sm:grid-cols-3">
              <DevSelect
                v-model="outcomeDraft.agendaItemId"
                :options="agendaSelectOptions"
                :aria-label="t('Пункт повестки')"
                class="h-8 border-control bg-background text-xs"
              />
              <DevSelect
                v-model="outcomeDraft.assigneeId"
                :options="assigneeOptions"
                :aria-label="t('Ответственный')"
                class="h-8 border-control bg-background text-xs"
              />
              <Input
                v-model="outcomeDraft.dueDate"
                type="date"
                :aria-label="t('Срок')"
                class="h-8 text-xs"
              />
            </div>
            <div class="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" class="min-h-7 text-xs" @click="outcomeFormOpen = false"> {{ t('Отмена') }} </Button>
              <Button
                type="submit"
                variant="default"
                size="sm"
                class="min-h-7 text-xs"
                :disabled="!outcomeDraft.title.trim() || busyId === 'outcome:create'"
              > {{ t('Сохранить') }} </Button>
            </div>
          </form>

          <ul v-if="bundle.outcomes.length" class="divide-y divide-border/60 rounded-lg border border-border">
            <li
              v-for="o in bundle.outcomes"
              :key="o.id"
              class="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm"
              :data-test="`meeting-outcome-item-${o.id}`"
            >
              <div class="min-w-0 flex-1 basis-56">
                <div class="flex flex-wrap items-center gap-1.5">
                  <DevTag small :tone="o.kind === 'decision' ? 'success' : 'info'">
                    {{ o.kind === 'decision' ? t('Решение') : t('Поручение') }}
                  </DevTag>
                  <span class="font-medium text-foreground">{{ o.title }}</span>
                </div>
                <div class="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                  <span v-if="o.projectName">{{ o.projectName }}</span>
                  <span v-if="o.assigneeName">{{ t('Ответственный:') }} {{ o.assigneeName }}</span>
                  <span v-if="o.dueAt" class="inline-flex items-center gap-1">
                    <CalendarClock class="size-3" aria-hidden="true" />
                    {{ dayWithYear(o.dueAt) }}
                  </span>
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-1.5">
                <Button
                  v-if="o.createdRecord"
                  type="button"
                  variant="outline"
                  size="xs"
                  class="h-auto min-h-7 gap-1 rounded-md border-status-info-border bg-status-info-bg px-2 py-1 text-xs font-medium text-status-info-fg shadow-none hover:border-current/50 hover:bg-current/15 hover:underline active:bg-current/20 motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :data-test="`meeting-outcome-task-link-${o.id}`"
                  @click="emit('open-record', o.createdRecord.id)"
                >
                  <CheckCircle2 class="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{{ o.createdRecord.key }}</span>
                  <ArrowUpRight class="size-3! shrink-0" aria-hidden="true" />
                </Button>
                <Button
                  v-else-if="bundle.canPromoteTask"
                  type="button"
                  size="sm"
                  variant="outline"
                  class="min-h-7 text-xs"
                  :disabled="busyId === `task:${o.id}`"
                  :data-test="`meeting-outcome-promote-task-${o.id}`"
                  @click="promoteTask(o)"
                > {{ t('В задачу') }} </Button>

                <DevTag
                  v-if="o.createdDecision"
                  tone="success"
                  :data-test="`meeting-outcome-adr-badge-${o.id}`"
                >
                  ADR-{{ o.createdDecision.number }}
                </DevTag>
                <Button
                  v-else-if="o.kind === 'decision' && bundle.canPromoteDecision && o.projectId != null"
                  type="button"
                  size="sm"
                  variant="outline"
                  class="min-h-7 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :disabled="busyId === `decision:${o.id}`"
                  :data-test="`meeting-outcome-promote-decision-${o.id}`"
                  @click="promoteDecision(o)"
                >
                  <BookOpen class="size-3.5" aria-hidden="true" /> {{ t('В журнал ADR') }} </Button>

                <Button
                  v-if="bundle.canManage"
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="text-muted-foreground hover:text-destructive [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  :aria-label="t('Удалить итог')"
                  :disabled="busyId === `outcome:del:${o.id}`"
                  @click="removeOutcome(o.id)"
                >
                  <Trash2 class="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            </li>
          </ul>
          <p v-else class="text-xs text-muted-foreground"> {{ t('Решений и поручений пока нет. Зафиксируйте их здесь, чтобы в один клик создать задачи в «Разборе» или записи ADR.') }} </p>
        </section>
      </template>
    </div>
  </Card>

  <!-- Режим обзора проекта (DevOverview.vue) — только пункты этого проекта -->
  <Card v-else-if="projectId != null && (projectBundle || error)" class="overflow-hidden" data-test="project-meeting-items">
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/50 px-4 py-2 text-xs text-muted-foreground">
      <h2 class="min-w-0 grow truncate text-xs font-semibold uppercase tracking-wide"> {{ t('Совещания по проекту') }}<template v-if="projectTotalCount"> · {{ projectTotalCount }}</template>
      </h2>
      <div v-if="projectBundle && projectTotalCount > 0" class="flex flex-wrap items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          :selected="projectTab === 'action_item'"
          :aria-pressed="projectTab === 'action_item'"
          class="h-auto min-h-6 gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium motion-safe:active:translate-y-0"
          :class="projectTab === 'action_item' ? '' : 'text-muted-foreground hover:bg-muted'"
          data-test="project-meeting-tab-actions"
          @click="projectTab = 'action_item'"
        > {{ t('Поручения') }} <span class="tabular-nums">{{ projectBundle.actionItems.length }}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          :selected="projectTab === 'decision'"
          :aria-pressed="projectTab === 'decision'"
          class="h-auto min-h-6 gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium motion-safe:active:translate-y-0"
          :class="projectTab === 'decision' ? '' : 'text-muted-foreground hover:bg-muted'"
          data-test="project-meeting-tab-decisions"
          @click="projectTab = 'decision'"
        > {{ t('Решения') }} <span class="tabular-nums">{{ projectBundle.decisions.length }}</span>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          :selected="projectTab === 'agenda'"
          :aria-pressed="projectTab === 'agenda'"
          class="h-auto min-h-6 gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium motion-safe:active:translate-y-0"
          :class="projectTab === 'agenda' ? '' : 'text-muted-foreground hover:bg-muted'"
          data-test="project-meeting-tab-agenda"
          @click="projectTab = 'agenda'"
        > {{ t('Повестка') }} <span class="tabular-nums">{{ projectBundle.agendaItems.length }}</span>
        </Button>
      </div>
    </div>

    <p v-if="error" role="alert" class="px-4 py-3 text-xs text-status-danger-fg">{{ error }}</p>
    <template v-else-if="projectBundle">
      <p v-if="projectTotalCount === 0" class="px-4 py-4 text-sm text-muted-foreground"> {{ t('Решений и поручений со встреч по этому проекту пока нет.') }} </p>
      <ul v-else-if="projectTab === 'action_item'" class="divide-y divide-border/60">
        <li
          v-for="item in projectBundle.actionItems"
          :key="item.id"
          class="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm"
        >
          <div class="min-w-0 flex-1 basis-52">
            <p class="font-medium text-foreground">{{ item.title }}</p>
            <p class="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              <Button
                type="button"
                variant="link"
                size="xs"
                class="h-auto min-h-6 justify-start border-0 p-0 text-left text-xs font-normal whitespace-normal"
                @click="emit('open-record', item.meetingRecordId)"
              >
                {{ item.meetingTitle || t('Совещание #{v0}', { v0: item.meetingRecordId }) }}
              </Button>
              <span v-if="item.assigneeName">· {{ item.assigneeName }}</span>
              <span v-if="item.dueAt">{{ t('· до') }} {{ dayWithYear(item.dueAt) }}</span>
            </p>
          </div>
          <Button
            v-if="item.createdRecord"
            type="button"
            variant="outline"
            size="xs"
            class="h-auto min-h-7 gap-1 rounded-md border-status-info-border bg-status-info-bg px-2 py-1 text-xs font-medium text-status-info-fg shadow-none hover:border-current/50 hover:bg-current/15 hover:underline active:bg-current/20 motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3"
            @click="emit('open-record', item.createdRecord.id)"
          >
            {{ item.createdRecord.key }} <ArrowUpRight class="size-3" aria-hidden="true" />
          </Button>
          <Button
            v-else-if="projectBundle.canPromoteTask"
            type="button"
            size="sm"
            variant="outline"
            class="min-h-7 text-xs"
            :disabled="busyId === `task:${item.id}`"
            @click="promoteTask(item)"
          > {{ t('В задачу') }} </Button>
        </li>
        <li v-if="!projectBundle.actionItems.length" class="px-4 py-3 text-xs text-muted-foreground"> {{ t('Поручений по этому проекту пока нет.') }} </li>
      </ul>

      <ul v-else-if="projectTab === 'decision'" class="divide-y divide-border/60">
        <li
          v-for="item in projectBundle.decisions"
          :key="item.id"
          class="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm"
        >
          <div class="min-w-0 flex-1 basis-52">
            <p class="font-medium text-foreground">{{ item.title }}</p>
            <p class="mt-0.5 text-xs text-muted-foreground">
              <Button
                type="button"
                variant="link"
                size="xs"
                class="h-auto min-h-6 justify-start border-0 p-0 text-left text-xs font-normal whitespace-normal"
                @click="emit('open-record', item.meetingRecordId)"
              >
                {{ item.meetingTitle || t('Совещание #{v0}', { v0: item.meetingRecordId }) }}
              </Button>
            </p>
          </div>
          <DevTag v-if="item.createdDecision" tone="success">ADR-{{ item.createdDecision.number }}</DevTag>
          <Button
            v-else-if="projectBundle.canPromoteDecision"
            type="button"
            size="sm"
            variant="outline"
            class="min-h-7 text-xs"
            :disabled="busyId === `decision:${item.id}`"
            @click="promoteDecision(item)"
          > {{ t('В журнал ADR') }} </Button>
        </li>
        <li v-if="!projectBundle.decisions.length" class="px-4 py-3 text-xs text-muted-foreground"> {{ t('Решений со встреч по этому проекту пока нет.') }} </li>
      </ul>

      <ul v-else class="divide-y divide-border/60">
        <li v-for="a in projectBundle.agendaItems" :key="a.id" class="px-4 py-2.5 text-sm">
          <p class="font-medium text-foreground">{{ a.title }}</p>
          <p v-if="a.notes" class="mt-0.5 text-xs text-muted-foreground">{{ a.notes }}</p>
          <p class="mt-0.5 text-xs text-muted-foreground">
            <Button
              type="button"
              variant="link"
              size="xs"
              class="h-auto min-h-6 justify-start border-0 p-0 text-left text-xs font-normal whitespace-normal"
              @click="emit('open-record', a.meetingRecordId)"
            >
              {{ a.meetingTitle || t('Совещание #{v0}', { v0: a.meetingRecordId }) }}
            </Button>
          </p>
        </li>
        <li v-if="!projectBundle.agendaItems.length" class="px-4 py-3 text-xs text-muted-foreground"> {{ t('Пунктов повестки по этому проекту пока нет.') }} </li>
      </ul>
    </template>
  </Card>
</template>
