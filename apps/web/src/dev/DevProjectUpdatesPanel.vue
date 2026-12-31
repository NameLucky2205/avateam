<script setup lang="ts">
// Панель регулярных апдейтов здоровья проекта («В графике / Под риском / Отстаёт»)
// с авто-захватом метрик на момент публикации и напоминанием о еженедельном ритме (GitLab #160).

import { computed, ref, watch } from 'vue';
import {
  api,
  type ProjectHealth,
  type ProjectUpdatesListResult,
} from '../api';
import { AlertTriangle, CheckCircle2, Clock, Loader2, Send } from '@/components/icons';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { dayWithYear } from './dev-dates';
import { PROJECT_HEALTH_OPTIONS, healthOption } from './project-health';
import { t } from '@/i18n';

const props = defineProps<{
  projectId: number;
}>();

const emit = defineEmits<{
  (e: 'updated'): void;
}>();

const data = ref<ProjectUpdatesListResult | null>(null);
const loading = ref(false);
const error = ref('');

const selectedHealth = ref<ProjectHealth>('on_track');
const summary = ref('');
const saveSnapshot = ref(false);
const snapshotLabel = ref('');
const submitting = ref(false);
const submitError = ref('');

const canSubmit = computed(() => !submitting.value && summary.value.trim().length > 0);
let loadGen = 0;

async function load(): Promise<void> {
  const pid = props.projectId;
  if (!pid || !api.devProjectUpdates?.listUpdates) return;
  const gen = ++loadGen;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.devProjectUpdates.listUpdates(pid);
    if (gen !== loadGen || pid !== props.projectId) return;
    data.value = res;
    if (res.latestHealth) {
      selectedHealth.value = res.latestHealth;
    }
  } catch (e) {
    if (gen === loadGen && pid === props.projectId) {
      error.value = e instanceof Error ? e.message : t('Не удалось загрузить апдейты проекта');
    }
  } finally {
    if (gen === loadGen) loading.value = false;
  }
}

async function submitUpdate(): Promise<void> {
  const pid = props.projectId;
  if (!canSubmit.value || !api.devProjectUpdates?.createUpdate) return;
  submitting.value = true;
  submitError.value = '';
  try {
    await api.devProjectUpdates.createUpdate(pid, {
      health: selectedHealth.value,
      summary: summary.value.trim(),
      createSnapshot: saveSnapshot.value || undefined,
      snapshotLabel: saveSnapshot.value && snapshotLabel.value.trim()
        ? snapshotLabel.value.trim()
        : undefined,
    });
    if (pid !== props.projectId) return;
    summary.value = '';
    saveSnapshot.value = false;
    snapshotLabel.value = '';
    await load();
    emit('updated');
  } catch (e) {
    if (pid === props.projectId) {
      submitError.value = e instanceof Error ? e.message : t('Не удалось опубликовать апдейт');
    }
  } finally {
    submitting.value = false;
  }
}

watch(() => props.projectId, () => {
  loadGen += 1;
  data.value = null;
  error.value = '';
  selectedHealth.value = 'on_track';
  summary.value = '';
  saveSnapshot.value = false;
  snapshotLabel.value = '';
  submitError.value = '';
  void load();
}, { immediate: true });
</script>

<template>
  <div class="space-y-3 p-3" data-test="dev-project-updates-panel">
    <!-- Напоминание о еженедельном ритме -->
    <Banner
      v-if="data?.updateOverdue"
      tone="warning"
      data-test="project-update-overdue-banner"
    >
      <template #icon><Clock class="size-4" aria-hidden="true" /></template>
      <span class="font-medium">{{ t('Нужен еженедельный апдейт.') }}</span>
      <span v-if="data.lastUpdatedAt"> {{ t('Последний был') }} {{ dayWithYear(data.lastUpdatedAt) }}.</span>
      <span v-else> {{ t('У проекта ещё нет ни одного апдейта статуса.') }}</span>
    </Banner>

    <!-- Форма нового апдейта -->
    <form
      class="space-y-2.5 rounded-lg border border-border bg-background/50 p-2.5"
      data-test="project-update-form"
      @submit.prevent="submitUpdate"
    >
      <div class="text-xs font-medium">{{ t('Новый апдейт статуса') }}</div>

      <div class="flex flex-wrap gap-1.5" role="radiogroup" :aria-label="t('Состояние проекта')">
        <Button
          v-for="opt in PROJECT_HEALTH_OPTIONS"
          :key="opt.value"
          type="button"
          variant="outline"
          size="xs"
          role="radio"
          :aria-checked="selectedHealth === opt.value"
          :data-test="`health-pill-${opt.value}`"
          class="h-auto gap-1.5 rounded-full px-2.5 py-1 text-xs font-normal shadow-none motion-safe:active:translate-y-0"
          :class="selectedHealth === opt.value
            ? [opt.activeButtonClass, 'hover:border-current/50 hover:bg-current/15 active:bg-current/20']
            : 'border-border bg-background text-muted-foreground hover:text-foreground'"
          @click="selectedHealth = opt.value"
        >
          <span class="size-2 rounded-full" :class="opt.dotClass"></span>
          {{ t(opt.label) }}
        </Button>
      </div>

      <Textarea
        v-model="summary"
        rows="3"
        data-test="project-update-summary"
        :placeholder="t('Что продвинулось за неделю, где риски по срокам и что нужно для разблокировки…')"
        class="text-xs"
      />

      <div class="space-y-1.5">
        <label class="flex min-h-6 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
          <Checkbox
            :model-value="saveSnapshot"
            :aria-label="t('Сохранить снимок плана')"
            data-test="project-update-create-snapshot"
            @update:model-value="(v) => (saveSnapshot = v === true)"
          />
          <span>{{ t('Сохранить снимок плана') }}</span>
        </label>
        <Input
          v-if="saveSnapshot"
          v-model="snapshotLabel"
          type="text"
          data-test="project-update-snapshot-label"
          :placeholder="t('Название снимка (необязательно)')"
          class="h-8 text-xs"
        />
      </div>

      <p v-if="submitError" role="alert" class="text-xs text-destructive">{{ submitError }}</p>

      <div class="flex justify-end">
        <Button
          type="submit"
          variant="default"
          size="xs"
          :disabled="!canSubmit"
          data-test="project-update-submit"
          class="h-auto gap-1.5 rounded-md px-3 py-1.5 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
        >
          <Loader2 v-if="submitting" class="size-3.5 animate-spin" />
          <Send v-else class="size-3.5" /> {{ t('Опубликовать апдейт') }} </Button>
      </div>
    </form>

    <!-- Лента апдейтов -->
    <div v-if="loading && !data" class="flex items-center gap-2 py-4 text-xs text-muted-foreground">
      <Loader2 class="size-4 animate-spin" /> {{ t('Загружаю апдейты проекта…') }} </div>
    <p v-else-if="error" class="text-xs text-destructive">{{ error }}</p>
    <p
      v-else-if="!data?.items.length"
      data-test="project-updates-empty"
      class="py-2 text-xs text-muted-foreground"
    > {{ t('Апдейтов пока нет. Первый апдейт зафиксирует состояние проекта и базовый снимок плана.') }} </p>
    <ul v-else class="space-y-2.5" data-test="project-updates-feed">
      <li
        v-for="item in data.items"
        :key="item.id"
        data-test="project-update-item"
        class="rounded-lg border border-border p-2.5 text-xs"
      >
        <div class="flex flex-wrap items-center justify-between gap-1.5">
          <span
            class="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium"
            :class="healthOption(item.health)?.pillClass"
          >
            <span class="size-1.5 rounded-full" :class="healthOption(item.health)?.dotClass"></span>
            {{ healthOption(item.health)?.label }}
          </span>
          <span class="text-xs text-muted-foreground">
            <template v-if="item.authorName">{{ item.authorName }} · </template>{{ dayWithYear(item.createdAt) }}
          </span>
        </div>

        <p class="mt-2 whitespace-pre-line text-foreground">{{ item.summary }}</p>

        <!-- Авто-снимок метрик на момент апдейта -->
        <div
          class="mt-2 flex flex-wrap gap-1.5 text-xs text-muted-foreground"
          data-test="project-update-metrics"
        >
          <span class="rounded bg-muted px-1.5 py-0.5 tabular-nums"> {{ t('открыто') }} {{ item.metrics.openTasks }}
          </span>
          <span class="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 tabular-nums">
            <CheckCircle2 class="size-3 text-status-success-icon" /> {{ t('готово') }} {{ item.metrics.doneTasks }}
          </span>
          <span
            v-if="item.metrics.overdueTasks > 0"
            class="inline-flex items-center gap-1 rounded bg-[var(--v5b-destructive-soft-bg)] px-1.5 py-0.5 tabular-nums text-[var(--v5b-destructive-soft-fg)]"
          >
            <AlertTriangle class="size-3" /> {{ t('просрочено') }} {{ item.metrics.overdueTasks }}
          </span>
          <span
            v-if="item.metrics.milestonesTotal > 0"
            class="rounded bg-muted px-1.5 py-0.5 tabular-nums"
          > {{ t('вехи') }} {{ item.metrics.milestonesClosed }}/{{ item.metrics.milestonesTotal }}
          </span>
          <span
            v-if="item.metrics.plannedDueAt"
            class="rounded bg-muted px-1.5 py-0.5"
          > {{ t('срок') }} {{ dayWithYear(item.metrics.plannedDueAt) }}
          </span>
        </div>
      </li>
    </ul>
  </div>
</template>
