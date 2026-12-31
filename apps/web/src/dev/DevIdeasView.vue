<script setup lang="ts">
// Экран «Замыслы» проекта (GitLab #399, Figma 461:5596):
// слева 3 таблицы («Обсуждаем», «Решено делать», «Отложено и не делаем»),
// справа карточка выбранного замысла с голосованием по вариантам, обсуждением
// и кнопками решения («Делаем → эпик», «Отложить», «Не делаем»).
import { computed, ref, watch } from 'vue';
import { api } from '../api';
import type { CreateIdeaPayload, DevIdeaItem, DevIdeasListResult } from '../api/dev-ideas';
import { toast } from '@/components/ui/sonner';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Loader2, Pencil, Plus, Send, Sparkles } from '@/components/icons';
import DevTag from './DevTag.vue';
import PersonAvatar from './PersonAvatar.vue';
import DevIdeaNewDialog from './DevIdeaNewDialog.vue';
import {
  formatShortIdeaDate,
  ideaStatusLabel,
  ideaStatusTone,
  matchesIdeaFilter,
  pluralVotes,
  type IdeaFilter,
} from './ideas';
import { t } from '@/i18n';

const props = defineProps<{
  projectId: number;
  changedAt?: unknown;
}>();

const emit = defineEmits<{
  'open-record': [id: number];
  changed: [];
}>();

const data = ref<DevIdeasListResult | null>(null);
const loading = ref(true);
const error = ref('');
const filter = ref<IdeaFilter>('all');
const selectedId = ref<number | null>(null);

const newDialogOpen = ref(false);
const editingIdea = ref<DevIdeaItem | null>(null);
const savingIdea = ref(false);
const rulesOpen = ref(false);

const addingOption = ref(false);
const newOptTitle = ref('');
const newOptEstimate = ref('');
const newOptDetails = ref('');
const busyOption = ref(false);

const commentDraft = ref('');
const showAllComments = ref(false);
const busyComment = ref(false);
const votingOptionId = ref<number | null>(null);

const NONE_VALUE = '__none__';
const decideMode = ref<'accepted' | 'postponed' | 'rejected' | null>(null);
const decideReason = ref('');
const decideReleaseBoardId = ref<number | null>(null);
const decideOptionId = ref<number | null>(null);
const decideBusy = ref(false);

let loadSeq = 0;
async function load(): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.devIdeas.list(props.projectId);
    if (seq !== loadSeq) return;
    data.value = res;
    if (selectedId.value == null || !res.items.some((i) => i.id === selectedId.value)) {
      selectedId.value = res.items[0]?.id ?? null;
    }
  } catch (e) {
    if (seq === loadSeq) error.value = e instanceof Error ? e.message : t('Не удалось загрузить замыслы');
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

watch([() => props.projectId, () => props.changedAt], () => {
  void load();
}, { immediate: true });

const filteredItems = computed(() => (data.value?.items ?? []).filter((i) => matchesIdeaFilter(i, filter.value)));
const discussingItems = computed(() => filteredItems.value.filter((i) => i.status === 'draft' || i.status === 'discussing' || i.status === 'ready'));
const acceptedItems = computed(() => filteredItems.value.filter((i) => i.status === 'accepted'));
const closedItems = computed(() => filteredItems.value.filter((i) => i.status === 'postponed' || i.status === 'rejected'));

const selected = computed<DevIdeaItem | null>(() => {
  const items = data.value?.items ?? [];
  return items.find((i) => i.id === selectedId.value) ?? filteredItems.value[0] ?? null;
});

watch(() => selected.value?.id, () => {
  showAllComments.value = false;
  addingOption.value = false;
  commentDraft.value = '';
  newOptTitle.value = '';
  newOptEstimate.value = '';
  newOptDetails.value = '';
});

const visibleComments = computed(() => {
  const list = selected.value?.comments ?? [];
  return showAllComments.value || list.length <= 3 ? list : list.slice(-3);
});

const filterChips = computed(() => {
  const c = data.value?.counts ?? { all: 0, discussing: 0, accepted: 0, postponed: 0, rejected: 0 };
  return [
    { key: 'all' as const, label: t('Все · {v0}', { v0: c.all }) },
    { key: 'discussing' as const, label: t('Обсуждаем · {v0}', { v0: c.discussing }) },
    { key: 'accepted' as const, label: t('Решено делать · {v0}', { v0: c.accepted }) },
    { key: 'postponed' as const, label: t('Отложено · {v0}', { v0: c.postponed }) },
    { key: 'rejected' as const, label: t('Не делаем · {v0}', { v0: c.rejected }) },
  ];
});

function openCreate(): void {
  editingIdea.value = null;
  newDialogOpen.value = true;
}

function openEdit(item: DevIdeaItem): void {
  editingIdea.value = item;
  newDialogOpen.value = true;
}

async function onSaveIdea(payload: CreateIdeaPayload): Promise<void> {
  savingIdea.value = true;
  try {
    if (editingIdea.value) {
      await api.devIdeas.update(editingIdea.value.id, {
        title: payload.title,
        summary: payload.summary,
        problem: payload.problem,
        audience: payload.audience,
        audienceNote: payload.audienceNote,
        successCriteria: payload.successCriteria,
        sourceLabel: payload.sourceLabel,
        estimateHint: payload.estimateHint,
        ...(payload.status !== undefined && payload.status !== editingIdea.value.status ? { status: payload.status } : {}),
      });
      toast.success(t('Замысел обновлён'));
    } else {
      const created = await api.devIdeas.create(payload);
      selectedId.value = created.id;
      toast.success(t('Замысел создан'));
    }
    newDialogOpen.value = false;
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить замысел'));
  } finally {
    savingIdea.value = false;
  }
}

async function submitNewOption(): Promise<void> {
  const idea = selected.value;
  if (!idea || !newOptTitle.value.trim() || busyOption.value) return;
  busyOption.value = true;
  try {
    await api.devIdeas.addOption(idea.id, {
      title: newOptTitle.value.trim(),
      estimateHint: newOptEstimate.value.trim(),
      details: newOptDetails.value.trim(),
    });
    newOptTitle.value = '';
    newOptEstimate.value = '';
    newOptDetails.value = '';
    addingOption.value = false;
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось добавить вариант'));
  } finally {
    busyOption.value = false;
  }
}

async function voteOption(optionId: number): Promise<void> {
  const idea = selected.value;
  if (!idea || votingOptionId.value !== null) return;
  votingOptionId.value = optionId;
  try {
    await api.devIdeas.vote(idea.id, optionId);
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить голос'));
  } finally {
    votingOptionId.value = null;
  }
}

async function submitComment(): Promise<void> {
  const idea = selected.value;
  const text = commentDraft.value.trim();
  if (!idea || !text || busyComment.value) return;
  busyComment.value = true;
  try {
    await api.devIdeas.addComment(idea.id, text);
    commentDraft.value = '';
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось отправить комментарий'));
  } finally {
    busyComment.value = false;
  }
}

function openDecide(mode: 'accepted' | 'postponed' | 'rejected'): void {
  const idea = selected.value;
  if (!idea) return;
  decideMode.value = mode;
  decideReason.value = '';
  decideReleaseBoardId.value = data.value?.releases[0]?.boardId ?? null;
  const topOpt = [...idea.options].sort((a, b) => b.votes - a.votes)[0];
  decideOptionId.value = topOpt?.id ?? null;
}

async function submitDecision(): Promise<void> {
  const idea = selected.value;
  const mode = decideMode.value;
  if (!idea || !mode || decideBusy.value) return;
  if ((mode === 'postponed' || mode === 'rejected') && !decideReason.value.trim()) {
    toast.error(t('Укажите причину решения'));
    return;
  }
  decideBusy.value = true;
  try {
    const res = await api.devIdeas.decide(idea.id, {
      decision: mode,
      reason: decideReason.value.trim() || null,
      ...(mode === 'accepted' ? { releaseBoardId: decideReleaseBoardId.value, optionId: decideOptionId.value } : {}),
    });
    decideMode.value = null;
    if (res.epic) {
      toast.success(t('Создан эпик {v0}', { v0: res.epic.key }));
      emit('changed');
    } else {
      toast.success(mode === 'postponed' ? t('Замысел отложен') : t('Замысел закрыт с причиной'));
    }
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить решение'));
  } finally {
    decideBusy.value = false;
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-6 xl:flex-row xl:items-start xl:gap-6" data-test="dev-ideas-view">
    <div class="flex min-w-0 flex-1 flex-col gap-4">
      <!-- Шапка -->
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0 flex-1">
          <h2 class="text-2xl font-semibold tracking-tight text-foreground">{{ t('Замыслы') }}</h2>
          <p class="mt-0.5 text-sm text-muted-foreground"> {{ t('Здесь придумывают и обсуждают продукт. Задачи появляются после решения «делаем»') }} </p>
        </div>
        <div class="flex items-center gap-2">
          <Button type="button" size="sm" variant="ghost" data-test="ideas-rules-btn" @click="rulesOpen = true">{{ t('Правила') }}</Button>
          <Button type="button" size="sm" variant="default" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" data-test="ideas-new-btn" @click="openCreate">
            <Plus class="size-3.5" /> {{ t('Новый замысел') }} </Button>
        </div>
      </div>

      <!-- Фильтры -->
      <div class="flex flex-wrap items-center gap-2" role="group" :aria-label="t('Фильтр замыслов')">
        <Button
          v-for="chip in filterChips"
          :key="chip.key"
          type="button"
          variant="outline"
          size="xs"
          :selected="filter === chip.key"
          :aria-pressed="filter === chip.key"
          :data-test="`ideas-filter-${chip.key}`"
          class="h-auto rounded-full px-2.5 py-0.5 text-sm font-normal shadow-none motion-safe:active:translate-y-0"
          @click="filter = chip.key"
        >{{ chip.label }}</Button>
      </div>

      <Banner v-if="error" tone="danger">
        {{ error }}
        <template #actions>
          <Button type="button" size="sm" variant="outline" @click="load">{{ t('Повторить') }}</Button>
        </template>
      </Banner>

      <div v-else-if="loading && !data" class="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 class="size-4 animate-spin" /> {{ t('Загружаем замыслы…') }} </div>

      <div
        v-else-if="!filteredItems.length"
        class="flex flex-col items-center gap-3 rounded-xl border border-border bg-card px-6 py-10 text-center"
        data-test="ideas-empty"
      >
        <Sparkles class="size-7 text-muted-foreground" />
        <p class="text-sm font-medium text-foreground">
          {{ data?.items.length ? t('По выбранному фильтру замыслов нет') : t('Замыслов пока нет') }}
        </p>
        <p class="max-w-md text-xs text-muted-foreground"> {{ t('Запишите идею с проблемой, вариантами и критерием успеха — команда проголосует, а кнопка «Делаем → эпик» сразу создаст эпик в проекте.') }} </p>
        <Button type="button" size="sm" variant="default" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" @click="openCreate"><Plus class="size-3.5" /> {{ t('Новый замысел') }}</Button>
      </div>

      <template v-else>
        <!-- Таблица 1: Обсуждаем -->
        <section v-if="discussingItems.length" class="overflow-hidden rounded-xl border border-border bg-card" data-test="ideas-group-discussing">
          <div class="grid grid-cols-[minmax(0,1fr)_8.5rem_4.5rem_5.5rem_7.5rem] items-center gap-3 bg-muted/50 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground max-md:grid-cols-[minmax(0,1fr)_auto]">
            <span>{{ t('Обсуждаем ·') }} {{ discussingItems.length }}</span>
            <span class="max-md:hidden">{{ t('Откуда') }}</span>
            <span class="max-md:hidden">{{ t('Голоса') }}</span>
            <span class="max-md:hidden">{{ t('Оценка') }}</span>
            <span>{{ t('Состояние') }}</span>
          </div>
          <Button
            v-for="item in discussingItems"
            :key="item.id"
            type="button"
            variant="ghost"
            size="default"
            :data-test="`idea-row-${item.id}`"
            class="grid h-auto w-full grid-cols-[minmax(0,1fr)_8.5rem_4.5rem_5.5rem_7.5rem] items-center justify-stretch gap-3 whitespace-normal rounded-none border-0 border-t border-border px-4 py-3 text-left text-sm font-normal hover:bg-muted/40 active:bg-muted/60 focus-visible:focus-ring-inset motion-safe:active:translate-y-0 max-md:grid-cols-[minmax(0,1fr)_auto]"
            :class="selected?.id === item.id ? 'bg-primary/5' : ''"
            @click="selectedId = item.id"
          >
            <div class="min-w-0">
              <div class="font-medium text-foreground">{{ item.title }}</div>
              <div v-if="item.summary || item.problem" class="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                {{ item.summary || item.problem }}
              </div>
            </div>
            <span class="truncate text-xs text-muted-foreground max-md:hidden">{{ item.sourceLabel || item.createdByName }}</span>
            <span class="tabular-nums text-foreground max-md:hidden">{{ item.votesTotal }}</span>
            <span class="truncate text-xs text-muted-foreground max-md:hidden">{{ item.estimateHint || t('нет') }}</span>
            <div>
              <DevTag :tone="ideaStatusTone(item.status)" small>{{ ideaStatusLabel(item.status) }}</DevTag>
            </div>
          </Button>
        </section>

        <!-- Таблица 2: Решено делать -->
        <section v-if="acceptedItems.length" class="overflow-hidden rounded-xl border border-border bg-card" data-test="ideas-group-accepted">
          <div class="grid grid-cols-[minmax(0,1fr)_11rem_9rem_6.5rem] items-center gap-3 bg-muted/50 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground max-md:grid-cols-[minmax(0,1fr)_auto]">
            <span>{{ t('Решено делать ·') }} {{ acceptedItems.length }}</span>
            <span class="max-md:hidden">{{ t('Ход') }}</span>
            <span class="max-md:hidden">{{ t('Релиз') }}</span>
            <span />
          </div>
          <div
            v-for="item in acceptedItems"
            :key="item.id"
            :data-test="`idea-row-${item.id}`"
            class="grid grid-cols-[minmax(0,1fr)_11rem_9rem_6.5rem] items-center gap-3 border-t border-border px-4 py-3 text-sm transition-colors hover:bg-muted/40 max-md:grid-cols-[minmax(0,1fr)_auto]"
            :class="selected?.id === item.id ? 'bg-primary/5' : ''"
          >
            <Button
              type="button"
              variant="ghost"
              size="default"
              class="block h-auto w-full min-w-0 whitespace-normal rounded border-0 p-0 text-left font-normal hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
              @click="selectedId = item.id"
            >
              <div class="font-medium text-foreground">{{ item.title }}</div>
              <div class="mt-0.5 text-xs text-muted-foreground">
                <template v-if="item.decidedAt">{{ t('решение') }} {{ formatShortIdeaDate(item.decidedAt) }}</template>
                <template v-if="item.epic"> · {{ item.epic.key }}</template>
              </div>
            </Button>
            <div class="flex flex-col gap-1 max-md:hidden">
              <div class="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div class="h-full rounded-full bg-status-success-icon" :style="{ width: `${item.epic?.percent ?? 0}%` }" />
              </div>
              <span class="text-xs text-muted-foreground">
                {{ item.epic && item.epic.totalTasks > 0 ? t('{v0} из {v1} задач', { v0: item.epic.doneTasks, v1: item.epic.totalTasks }) : t('задач пока нет') }}
              </span>
            </div>
            <div class="min-w-0 text-xs max-md:hidden">
              <div class="truncate font-medium text-foreground">{{ item.release?.version || item.release?.name || '—' }}</div>
              <div v-if="item.release?.endsOn" class="text-muted-foreground">{{ t('срок') }} {{ formatShortIdeaDate(item.release.endsOn) }}</div>
            </div>
            <div class="flex justify-end">
              <Button
                v-if="item.epic"
                type="button"
                size="sm"
                variant="outline"
                class="h-7 px-2.5 text-xs"
                :data-test="`idea-open-epic-${item.id}`"
                @click="emit('open-record', item.epic.recordId)"
              >{{ t('К эпику') }}</Button>
            </div>
          </div>
        </section>

        <!-- Таблица 3: Отложено и не делаем -->
        <section v-if="closedItems.length" class="overflow-hidden rounded-xl border border-border bg-card" data-test="ideas-group-closed">
          <div class="grid grid-cols-[minmax(0,1fr)_16rem_7rem] items-center gap-3 bg-muted/50 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground max-md:grid-cols-[minmax(0,1fr)_auto]">
            <span>{{ t('Отложено и не делаем ·') }} {{ closedItems.length }}</span>
            <span class="max-md:hidden">{{ t('Почему') }}</span>
            <span />
          </div>
          <Button
            v-for="item in closedItems"
            :key="item.id"
            type="button"
            variant="ghost"
            size="default"
            :data-test="`idea-row-${item.id}`"
            class="grid h-auto w-full grid-cols-[minmax(0,1fr)_16rem_7rem] items-center justify-stretch gap-3 whitespace-normal rounded-none border-0 border-t border-border px-4 py-3 text-left text-sm font-normal hover:bg-muted/40 active:bg-muted/60 focus-visible:focus-ring-inset motion-safe:active:translate-y-0 max-md:grid-cols-[minmax(0,1fr)_auto]"
            :class="selected?.id === item.id ? 'bg-primary/5' : ''"
            @click="selectedId = item.id"
          >
            <span class="min-w-0 font-medium text-foreground">{{ item.title }}</span>
            <span class="truncate text-xs text-muted-foreground max-md:hidden">{{ item.decisionReason || '—' }}</span>
            <div class="flex justify-end">
              <DevTag tone="neutral" small>{{ ideaStatusLabel(item.status) }}</DevTag>
            </div>
          </Button>
        </section>
      </template>
    </div>

    <!-- Правая панель выбранного замысла -->
    <aside v-if="selected" class="flex w-full shrink-0 flex-col gap-4 xl:w-[25rem]" data-test="idea-detail-panel">
      <!-- Карточка 1: Паспорт замысла -->
      <section class="overflow-hidden rounded-xl border border-border bg-card">
        <div class="flex items-center justify-between gap-2 bg-muted/50 px-4 py-2.5">
          <h3 class="min-w-0 truncate text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {{ selected.title }}
          </h3>
          <Button type="button" size="xs" variant="ghost" class="h-6 px-2 text-xs [&_svg:not(.v5b-glass-icon)]:size-3" @click="openEdit(selected)">
            <Pencil class="size-3" /> {{ t('Править') }} </Button>
        </div>
        <dl class="divide-y divide-border text-sm">
          <div class="grid grid-cols-[5.75rem_minmax(0,1fr)] gap-3 px-4 py-3">
            <dt class="text-muted-foreground">{{ t('Проблема') }}</dt>
            <dd class="whitespace-pre-line text-foreground">{{ selected.problem || selected.summary || t('Не описана') }}</dd>
          </div>
          <div class="grid grid-cols-[5.75rem_minmax(0,1fr)] gap-3 px-4 py-3">
            <dt class="text-muted-foreground">{{ t('Для кого') }}</dt>
            <dd>
              <div class="text-foreground">{{ selected.audience || t('Не указано') }}</div>
              <div v-if="selected.audienceNote" class="text-xs text-muted-foreground">{{ selected.audienceNote }}</div>
            </dd>
          </div>
          <div class="grid grid-cols-[5.75rem_minmax(0,1fr)] gap-3 px-4 py-3">
            <dt class="text-muted-foreground">{{ t('Как поймём') }}</dt>
            <dd class="text-foreground">{{ selected.successCriteria || t('Не указано') }}</dd>
          </div>
          <div v-if="selected.decisionReason" class="grid grid-cols-[5.75rem_minmax(0,1fr)] gap-3 px-4 py-3">
            <dt class="text-muted-foreground">{{ t('Решение') }}</dt>
            <dd class="text-foreground">
              <div>{{ selected.decisionReason }}</div>
              <div v-if="selected.decidedByName" class="mt-0.5 text-xs text-muted-foreground">
                {{ selected.decidedByName }}<template v-if="selected.decidedAt"> · {{ formatShortIdeaDate(selected.decidedAt) }}</template>
              </div>
            </dd>
          </div>
        </dl>
      </section>

      <!-- Карточка 2: Варианты и голосование -->
      <section class="overflow-hidden rounded-xl border border-border bg-card">
        <div class="flex items-center justify-between gap-2 bg-muted/50 px-4 py-2.5">
          <span class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{{ t('Варианты') }}</span>
          <div class="flex items-center gap-2">
            <span class="text-xs text-muted-foreground">{{ pluralVotes(selected.votesTotal) }}</span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="h-auto rounded border-0 px-1.5 py-0.5 text-xs font-medium text-primary hover:bg-primary/10 active:bg-primary/15"
              data-test="idea-add-option-btn"
              @click="addingOption = !addingOption"
            >{{ t('+ Вариант') }}</Button>
          </div>
        </div>
        <div v-if="selected.options.length">
          <Button
            v-for="(opt, idx) in selected.options"
            :key="opt.id"
            type="button"
            variant="ghost"
            size="default"
            :disabled="votingOptionId !== null"
            :data-test="`idea-option-${opt.id}`"
            class="flex h-auto w-full flex-col items-stretch justify-start gap-1.5 whitespace-normal rounded-none border-0 border-t border-border first:border-t-0 px-4 py-3 text-left font-normal hover:bg-muted/30 active:bg-muted/50 focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
            @click="voteOption(opt.id)"
          >
            <div class="flex items-center justify-between gap-2 text-sm">
              <span class="font-medium text-foreground">{{ opt.label }} · {{ opt.title }}</span>
              <DevTag :tone="opt.votedByMe || (idx === 0 && opt.votes > 0) ? 'success' : 'neutral'" small> {{ t('за') }} {{ opt.votes }}
              </DevTag>
            </div>
            <div class="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                class="h-full rounded-full transition-all"
                :class="opt.votedByMe || idx === 0 ? 'bg-status-success-icon' : 'bg-status-info-icon'"
                :style="{ width: `${opt.percent}%` }"
              />
            </div>
            <p v-if="opt.estimateHint || opt.details" class="text-xs text-muted-foreground">
              {{ [opt.estimateHint, opt.details].filter(Boolean).join(' · ') }}
            </p>
          </Button>
        </div>
        <p v-else class="px-4 py-3 text-xs text-muted-foreground"> {{ t('Вариантов пока нет — добавьте альтернативы А и Б, чтобы команда проголосовала.') }} </p>
        <form v-if="addingOption" class="flex flex-col gap-2 border-t border-border bg-muted/20 p-3" @submit.prevent="submitNewOption">
          <Input v-model="newOptTitle" maxlength="240" :placeholder="t('Название варианта')" />
          <div class="grid grid-cols-2 gap-2">
            <Input v-model="newOptEstimate" maxlength="80" :placeholder="t('~5 очков')" />
            <Input v-model="newOptDetails" maxlength="600" :placeholder="t('Детали / релиз')" />
          </div>
          <div class="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" @click="addingOption = false">{{ t('Отмена') }}</Button>
            <Button type="submit" size="sm" variant="default" :disabled="busyOption || !newOptTitle.trim()">{{ t('Добавить') }}</Button>
          </div>
        </form>
      </section>

      <!-- Карточка 3: Обсуждение и действия решения -->
      <section class="overflow-hidden rounded-xl border border-border bg-card">
        <div class="flex items-center justify-between gap-2 bg-muted/50 px-4 py-2.5">
          <span class="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {{ t('Обсуждение ·') }} {{ selected.commentsCount }}
          </span>
          <Button
            v-if="selected.comments.length > 3"
            type="button"
            variant="link"
            size="xs"
            class="h-auto border-0 rounded p-0 text-xs font-medium text-foreground"
            @click="showAllComments = !showAllComments"
          >{{ showAllComments ? t('Свернуть') : t('Все') }}</Button>
        </div>

        <div v-if="visibleComments.length" class="divide-y divide-border">
          <div v-for="c in visibleComments" :key="c.id" class="flex items-start gap-3 px-4 py-3 text-sm">
            <PersonAvatar :name="c.authorName" :seed="c.authorId ?? c.id" size="sm" class="mt-0.5 shrink-0" />
            <div class="min-w-0 flex-1">
              <p class="whitespace-pre-line text-foreground">{{ c.body }}</p>
              <p class="mt-0.5 text-xs text-muted-foreground">
                {{ c.authorName }} · {{ formatShortIdeaDate(c.createdAt) }}
              </p>
            </div>
          </div>
        </div>
        <p v-else class="px-4 py-3 text-xs text-muted-foreground">{{ t('Комментариев пока нет.') }}</p>

        <form class="flex items-center gap-2 border-t border-border px-3 py-2.5" @submit.prevent="submitComment">
          <Input v-model="commentDraft" maxlength="4000" :placeholder="t('Добавить аргумент в обсуждение…')" class="h-8 text-xs" />
          <Button type="submit" size="sm" variant="outline" class="h-8 shrink-0 px-2.5 [&_svg:not(.v5b-glass-icon)]:size-3.5" :disabled="busyComment || !commentDraft.trim()" :aria-label="t('Отправить комментарий')">
            <Send class="size-3.5" />
          </Button>
        </form>

        <!-- Кнопки решения -->
        <div class="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3">
          <Button
            v-if="selected.status !== 'accepted' && data?.canCreateEpic"
            type="button"
            variant="default"
            size="sm"
            data-test="idea-decide-accept"
            @click="openDecide('accepted')"
          >{{ t('Делаем → эпик') }}</Button>
          <Button
            v-else-if="selected.epic"
            type="button"
            size="sm"
            variant="outline"
            @click="emit('open-record', selected.epic.recordId)"
          >{{ t('Открыть эпик') }} {{ selected.epic.key }}</Button>
          <Button
            v-if="selected.status !== 'accepted' && selected.status !== 'postponed'"
            type="button"
            size="sm"
            variant="outline"
            data-test="idea-decide-postpone"
            @click="openDecide('postponed')"
          >{{ t('Отложить') }}</Button>
          <Button
            v-if="selected.status !== 'accepted' && selected.status !== 'rejected'"
            type="button"
            size="sm"
            variant="ghost"
            data-test="idea-decide-reject"
            @click="openDecide('rejected')"
          >{{ t('Не делаем') }}</Button>
        </div>
      </section>
    </aside>

    <!-- Диалог создания/редактирования замысла -->
    <DevIdeaNewDialog
      v-model:open="newDialogOpen"
      :project-id="projectId"
      :editing="editingIdea"
      :saving="savingIdea"
      @save="onSaveIdea"
    />

    <!-- Диалог решения -->
    <Dialog :open="decideMode !== null" @update:open="(v) => { if (!v) decideMode = null; }">
      <DialogContent class="sm:max-w-md" data-test="idea-decide-dialog">
        <DialogHeader>
          <DialogTitle>
            {{ decideMode === 'accepted' ? t('Берём в работу → создать эпик') : decideMode === 'postponed' ? t('Отложить замысел') : t('Закрыть: не делаем') }}
          </DialogTitle>
          <DialogDescription>
            {{ decideMode === 'accepted'
              ? t('В проекте автоматически создастся эпик (задача), а замысел перейдёт в «Решено делать».')
              : t('Запишите причину, чтобы команда не обсуждала ту же идею по кругу.') }}
          </DialogDescription>
        </DialogHeader>
        <form class="flex flex-col gap-3" @submit.prevent="submitDecision">
          <template v-if="decideMode === 'accepted'">
            <div v-if="selected?.options.length" class="flex flex-col gap-1">
              <label for="decide-option" class="text-xs font-medium text-muted-foreground">{{ t('Выбранный вариант') }}</label>
              <Select
                :model-value="decideOptionId != null ? String(decideOptionId) : NONE_VALUE"
                @update:model-value="(v) => { decideOptionId = v === NONE_VALUE || v == null ? null : Number(v); }"
              >
                <SelectTrigger id="decide-option" :aria-label="t('Выбранный вариант')">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem :value="NONE_VALUE">{{ t('Без привязки к варианту') }}</SelectItem>
                  <SelectItem v-for="o in selected.options" :key="o.id" :value="String(o.id)">
                    {{ o.label }} · {{ o.title }} {{ t('(за') }} {{ o.votes }})
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div v-if="data?.releases.length" class="flex flex-col gap-1">
              <label for="decide-release" class="text-xs font-medium text-muted-foreground">{{ t('Положить в релиз / веху') }}</label>
              <Select
                :model-value="decideReleaseBoardId != null ? String(decideReleaseBoardId) : NONE_VALUE"
                @update:model-value="(v) => { decideReleaseBoardId = v === NONE_VALUE || v == null ? null : Number(v); }"
              >
                <SelectTrigger id="decide-release" :aria-label="t('Положить в релиз / веху')">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem :value="NONE_VALUE">{{ t('Пока без релиза') }}</SelectItem>
                  <SelectItem v-for="r in data.releases" :key="r.boardId" :value="String(r.boardId)">
                    {{ [r.version, r.name].filter(Boolean).join(' · ') }}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </template>
          <div class="flex flex-col gap-1">
            <label for="decide-reason" class="text-xs font-medium text-muted-foreground">
              {{ decideMode === 'accepted' ? t('Комментарий к решению (необязательно)') : t('Почему *') }}
            </label>
            <textarea
              id="decide-reason"
              v-model="decideReason"
              :required="decideMode !== 'accepted'"
              rows="3"
              maxlength="2000"
              class="w-full rounded-md border border-control bg-background px-3 py-2 text-sm text-foreground outline-none focus-visible:focus-ring"
              :placeholder="decideMode === 'postponed' ? t('Например: сначала трекер в вебе, вернуться в 0.9') : decideMode === 'rejected' ? t('Например: код остаётся в GitLab, решение 0008') : t('Короткое пояснение к запуску')"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="default" :disabled="decideBusy" @click="decideMode = null">{{ t('Отмена') }}</Button>
            <Button type="submit" variant="default" size="default" :disabled="decideBusy || (decideMode !== 'accepted' && !decideReason.trim())" data-test="idea-decide-submit">
              {{ decideBusy ? t('Сохраняем…') : decideMode === 'accepted' ? t('Создать эпик') : t('Сохранить решение') }}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>

    <!-- Диалог правил -->
    <Dialog v-model:open="rulesOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ t('Как работают «Замыслы»') }}</DialogTitle>
          <DialogDescription>{{ t('Порядок от сырой идеи до задач в бэклоге.') }}</DialogDescription>
        </DialogHeader>
        <ul class="list-disc space-y-2 pl-5 text-sm text-foreground">
          <li><strong>{{ t('Сырое / Обсуждаем:') }}</strong> {{ t('описываем проблему, для кого это и как поймём успех. Предлагаем варианты А и Б и голосуем.') }}</li>
          <li><strong>{{ t('Делаем → эпик:') }}</strong> {{ t('одним действием создаётся эпик в проекте (и при желании привязывается к релизу); ход по подзадачам виден прямо в таблице.') }}</li>
          <li><strong>{{ t('Отложено / Не делаем:') }}</strong> {{ t('всегда фиксируется причина, чтобы команда не возвращалась к закрытому спору.') }}</li>
        </ul>
        <DialogFooter>
          <Button type="button" variant="default" size="sm" @click="rulesOpen = false">{{ t('Понятно') }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>
