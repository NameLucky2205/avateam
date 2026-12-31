<script setup lang="ts">
// «Фильтры» экрана «Спринт»: всё, чем отбирают реже, — под одной кнопкой со
// счётчиком включённых (GitLab #391).
import { computed } from 'vue';
import { TASK_DISCIPLINE_OPTIONS, TASK_SEVERITY_OPTIONS, type TaskDiscipline, type TaskSeverity } from '@avateam/shared';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { ChevronDown } from '@/components/icons';
import DevSelect from './DevSelect.vue';
import { NO_DISCIPLINE, type BlockerFilter } from './board-cards';
import { GIT_FILTERS, type GitFilter } from './board-git';
import { t } from '@/i18n';

const props = defineProps<{ components: string[]; environments: string[]; tags: string[]; hasGit: boolean }>();

const overdue = defineModel<boolean>('overdue', { required: true });
const blocker = defineModel<BlockerFilter>('blocker', { required: true });
const severity = defineModel<TaskSeverity | ''>('severity', { required: true });
const component = defineModel<string>('component', { required: true });
const environment = defineModel<string>('environment', { required: true });
const discipline = defineModel<TaskDiscipline | typeof NO_DISCIPLINE | ''>('discipline', { required: true });
const tag = defineModel<string>('tag', { required: true });
const git = defineModel<GitFilter>('git', { required: true });

const count = computed(() => [
  overdue.value, blocker.value === 'blocking', severity.value, component.value, environment.value, discipline.value, tag.value,
  git.value !== 'all',
].filter(Boolean).length);

function reset(): void {
  overdue.value = false;
  if (blocker.value === 'blocking') blocker.value = 'all';
  severity.value = '';
  component.value = '';
  environment.value = '';
  discipline.value = '';
  tag.value = '';
  git.value = 'all';
}
const allOption = computed(() => ({ value: '' as const, label: t('Все') }));
const named = (values: readonly string[]): Array<{ value: string; label: string }> => values.map((v) => ({ value: v, label: v }));
const severityOptions = computed(() => [
  allOption.value,
  ...TASK_SEVERITY_OPTIONS.map((opt) => ({ value: opt.value as TaskSeverity | '', label: t(opt.label) })),
]);
const disciplineOptions = computed(() => [
  allOption.value,
  ...TASK_DISCIPLINE_OPTIONS.map((opt) => ({ value: opt.value as TaskDiscipline | typeof NO_DISCIPLINE | '', label: t(opt.label) })),
  { value: NO_DISCIPLINE as TaskDiscipline | typeof NO_DISCIPLINE | '', label: t('Без направления') },
]);
const gitOptions = computed(() => GIT_FILTERS.map((f) => ({ value: f.key, label: t(f.label) })));
/** Отбор из сохранённого вида может указывать на значение, которого на доске уже нет, — его тоже показываем. */
const withPicked = (values: readonly string[], picked: string): string[] => (picked && !values.includes(picked) ? [picked, ...values] : [...values]);
const componentOptions = computed(() => [allOption.value, ...named(withPicked(props.components, component.value))]);
const environmentOptions = computed(() => [allOption.value, ...named(withPicked(props.environments, environment.value))]);
const tagOptions = computed(() => [allOption.value, ...named(withPicked(props.tags, tag.value))]);
</script>

<template>
  <Popover>
    <PopoverTrigger as-child>
      <Button
        size="sm" variant="outline" data-test="sprint-filters"
        :class="count > 0 ? 'border-primary text-primary' : ''"
      >{{ count > 0 ? t('Фильтры · {v0}', { v0: count }) : t('Фильтры') }} <ChevronDown class="!size-3 opacity-60" /></Button>
    </PopoverTrigger>
    <PopoverContent align="start" class="max-h-[70vh] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto">
      <div class="flex flex-col gap-3 text-sm" data-test="sprint-filters-panel">
        <label class="flex cursor-pointer items-center gap-2">
          <input v-model="overdue" type="checkbox" data-test="filter-overdue" /> {{ t('Просроченные') }} </label>
        <label class="flex cursor-pointer items-center gap-2" :title="t('Задачи, которых ждут другие открытые задачи')">
          <input
            type="checkbox" data-test="filter-blocking" :checked="blocker === 'blocking'"
            @change="blocker = ($event.target as HTMLInputElement).checked ? 'blocking' : 'all'"
          /> {{ t('Блокирует другие') }} </label>
        <label class="flex flex-col gap-1">
          <span class="text-xs text-muted-foreground">{{ t('Серьёзность') }}</span>
          <DevSelect v-model="severity" data-test="filter-severity" :options="severityOptions" />
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-xs text-muted-foreground">{{ t('Компонент') }}</span>
          <DevSelect v-model="component" data-test="filter-component" :options="componentOptions" />
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-xs text-muted-foreground">{{ t('Окружение') }}</span>
          <DevSelect v-model="environment" data-test="filter-environment" :options="environmentOptions" />
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-xs text-muted-foreground">{{ t('Направление') }}</span>
          <DevSelect v-model="discipline" data-test="filter-discipline" :options="disciplineOptions" />
        </label>
        <label v-if="tags.length > 0 || tag" class="flex flex-col gap-1">
          <span class="text-xs text-muted-foreground">{{ t('Тег') }}</span>
          <DevSelect v-model="tag" data-test="filter-tag" :options="tagOptions" />
        </label>
        <label v-if="hasGit || git !== 'all'" class="flex flex-col gap-1">
          <span class="text-xs text-muted-foreground">{{ t('Код') }}</span>
          <DevSelect v-model="git" data-test="filter-git" :options="gitOptions" />
        </label>
        <Button v-if="count > 0" size="sm" variant="ghost" data-test="sprint-filters-reset" @click="reset">{{ t('Сбросить фильтры') }}</Button>
      </div>
    </PopoverContent>
  </Popover>
</template>
