<script setup lang="ts">
// Компактные поля «Серьёзность», «Компонент» и «Окружение» в карточке задачи (GitLab #331).
// Вынесены в отдельный компонент, чтобы правки DevTaskPanel.vue оставались минимальными.

import { computed } from 'vue';
import { Layers, Server, ShieldAlert } from '@/components/icons';
import DevSelect from './DevSelect.vue';
import {
  disciplineLabel,
  normalizeTaskComponent,
  normalizeTaskDiscipline,
  normalizeTaskEnvironment,
  normalizeTaskSeverity,
  severityLabel,
  TASK_COMPONENTS,
  TASK_DISCIPLINE_OPTIONS,
  TASK_ENVIRONMENTS,
  TASK_SEVERITY_OPTIONS,
  type TaskDiscipline,
  type TaskSeverity,
} from '@avateam/shared';
import { t } from '@/i18n';

const props = defineProps<{
  recordId: number;
  severity: unknown;
  component: unknown;
  environment: unknown;
  /** Направление работы (GitLab #359); не передано — строка всё равно есть, пустая. */
  discipline?: unknown;
  mayEdit: boolean;
}>();

const emit = defineEmits<{
  (e: 'set-meta', field: 'severity' | 'component' | 'environment' | 'discipline', value: string | null): void;
}>();

const currentSeverity = computed<TaskSeverity | null>(() => normalizeTaskSeverity(props.severity));
const currentDiscipline = computed<TaskDiscipline | null>(() => normalizeTaskDiscipline(props.discipline));
const componentText = computed<string>(() => (typeof props.component === 'string' ? props.component : ''));
const environmentText = computed<string>(() => (typeof props.environment === 'string' ? props.environment : ''));

const compListId = computed<string>(() => `dev-components-list-${props.recordId}`);
const envListId = computed<string>(() => `dev-environments-list-${props.recordId}`);

const severityToneClass = computed<string>(() => {
  if (currentSeverity.value === 'P0') return 'border-status-danger-border bg-status-danger-bg text-status-danger-fg font-semibold';
  if (currentSeverity.value === 'P1') return 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-fg)] font-semibold';
  if (currentSeverity.value) return 'border-border bg-muted/60 text-muted-foreground';
  return 'border-transparent bg-transparent text-muted-foreground hover:border-border';
});

// Выбранное показывает только ответ сервера: отказ оставляет прежнее значение.
const severityChoices = computed(() => [
  { value: null as TaskSeverity | null, label: '—' },
  ...TASK_SEVERITY_OPTIONS.map((o) => ({ value: o.value as TaskSeverity | null, label: t(o.label) })),
]);
const disciplineChoices = computed(() => [
  { value: null as TaskDiscipline | null, label: '—' },
  ...TASK_DISCIPLINE_OPTIONS.map((o) => ({ value: o.value as TaskDiscipline | null, label: t(o.label) })),
]);

function commitComponent(raw: string): void {
  const next = normalizeTaskComponent(raw);
  const prev = normalizeTaskComponent(componentText.value);
  if (next === prev) return;
  emit('set-meta', 'component', next);
}

function commitEnvironment(raw: string): void {
  const next = normalizeTaskEnvironment(raw);
  const prev = normalizeTaskEnvironment(environmentText.value);
  if (next === prev) return;
  emit('set-meta', 'environment', next);
}
</script>

<template>
  <div class="flex items-center gap-3" data-test="severity-row">
    <span
      class="flex w-36 shrink-0 items-center gap-1.5 text-muted-foreground"
      :title="t('Серьёзность проблемы: P0 критичный, P1 высокий, P2 средний, P3 низкий')"
    >
      <ShieldAlert class="size-3.5" /> {{ t('Серьёзность') }} </span>
    <DevSelect
      v-if="mayEdit" data-test="severity-select" :aria-label="t('Серьёзность')" class="h-7 w-auto px-2 text-xs" :class="severityToneClass"
      :options="severityChoices" :model-value="currentSeverity" @update:model-value="(value) => emit('set-meta', 'severity', value)"
    />
    <span
      v-else
      data-test="severity-readonly"
      class="inline-flex items-center rounded border px-1.5 py-0.5 text-xs"
      :class="currentSeverity ? severityToneClass : 'border-transparent text-muted-foreground'"
    >{{ severityLabel(currentSeverity) }}</span>
  </div>

  <div class="flex items-center gap-3" data-test="component-row">
    <span
      class="flex w-36 shrink-0 items-center gap-1.5 text-muted-foreground"
      :title="t('Компонент системы (api, web, db, mail, security, qa или свой)')"
    >
      <Layers class="size-3.5" /> {{ t('Компонент') }} </span>
    <input
      v-if="mayEdit"
      type="text"
      maxlength="80"
      :list="compListId"
      :value="componentText"
      data-test="component-input"
      :aria-label="t('Компонент')"
      class="h-7 w-44 rounded border border-transparent bg-transparent px-1.5 text-sm outline-none placeholder:text-muted-foreground hover:border-border focus:border-primary"
      placeholder="api, web, db…"
      @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
      @blur="commitComponent(($event.target as HTMLInputElement).value)"
    />
    <span v-else data-test="component-readonly" class="text-sm text-muted-foreground">{{ componentText || '—' }}</span>
  </div>

  <div class="flex items-center gap-3" data-test="environment-row">
    <span
      class="flex w-36 shrink-0 items-center gap-1.5 text-muted-foreground"
      :title="t('Окружение, в котором проявляется задача (prod, staging, dev, local или стенд)')"
    >
      <Server class="size-3.5" /> {{ t('Окружение') }} </span>
    <input
      v-if="mayEdit"
      type="text"
      maxlength="64"
      :list="envListId"
      :value="environmentText"
      data-test="environment-input"
      :aria-label="t('Окружение')"
      class="h-7 w-44 rounded border border-transparent bg-transparent px-1.5 text-sm outline-none placeholder:text-muted-foreground hover:border-border focus:border-primary"
      placeholder="prod, staging, dev…"
      @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
      @blur="commitEnvironment(($event.target as HTMLInputElement).value)"
    />
    <span v-else data-test="environment-readonly" class="text-sm text-muted-foreground">{{ environmentText || '—' }}</span>
  </div>

  <div class="flex items-center gap-3" data-test="discipline-row">
    <span
      class="flex w-36 shrink-0 items-center gap-1.5 text-muted-foreground"
      :title="t('Направление работы: код (Frontend, Backend, Mobile, DevOps, QA) или дизайн, контент, управление')"
    >
      <Layers class="size-3.5" /> {{ t('Направление') }} </span>
    <DevSelect
      v-if="mayEdit" data-test="discipline-select" :aria-label="t('Направление работы')" class="h-7 w-auto border-transparent bg-transparent px-1.5"
      :class="currentDiscipline ? 'text-foreground' : 'text-muted-foreground'"
      :options="disciplineChoices" :model-value="currentDiscipline" @update:model-value="(value) => emit('set-meta', 'discipline', value)"
    />
    <span v-else data-test="discipline-readonly" class="text-sm text-muted-foreground">{{ disciplineLabel(currentDiscipline) }}</span>
  </div>

  <datalist :id="compListId">
    <option v-for="c in TASK_COMPONENTS" :key="c" :value="c" />
  </datalist>
  <datalist :id="envListId">
    <option v-for="env in TASK_ENVIRONMENTS" :key="env" :value="env" />
  </datalist>
</template>
