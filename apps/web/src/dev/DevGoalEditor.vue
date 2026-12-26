<script setup lang="ts">
import { reactive, ref } from 'vue';
import { Button } from '@/components/ui/button';
import { api, type GoalInput, type ProjectHealth, type RoadmapGoal, type RoadmapProject } from '../api';
import DevSelect from './DevSelect.vue';
import { PROJECT_HEALTH_OPTIONS } from './project-health';
import { goalStates, quarterOf } from './roadmap';
import { t } from '@/i18n';

const STATE_OPTIONS = (Object.entries(goalStates) as Array<[GoalInput['state'], string]>).map(([value, label]) => ({ value, label: t(label) }));
const HEALTH_OPTIONS: ReadonlyArray<{ value: ProjectHealth | null; label: string }> = [
  { value: null, label: t('Нет оценки') },
  ...PROJECT_HEALTH_OPTIONS.map((h) => ({ value: h.value, label: t(h.label) })),
];

const props = defineProps<{ goal?: RoadmapGoal; projects: RoadmapProject[] }>();
const emit = defineEmits<{ cancel: []; saved: [id: number] }>();
const draft = reactive<GoalInput>({
  title: props.goal?.title ?? '',
  quarter: props.goal?.quarter ?? quarterOf(new Date()),
  state: props.goal?.state ?? 'planned',
  health: props.goal?.health ?? null,
  projectIds: [...(props.goal?.projectIds ?? [])],
});
const error = ref('');
const saving = ref(false);
async function save() {
  if (saving.value) return;
  saving.value = true;
  error.value = '';
  try {
    const { id } = await api.devRoadmap.saveGoal(draft, props.goal);
    emit('saved', id);
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось сохранить цель. Повторите попытку.');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <form class="space-y-3 rounded-lg border border-border bg-background p-4 text-sm" @submit.prevent="save">
    <h3 class="font-semibold">{{ goal ? t('Изменить цель') : t('Квартальная цель') }}</h3>
    <p class="text-xs text-muted-foreground">{{ goal ? t('Владелец — ') + goal.owner : t('Вы станете владельцем цели.') }} {{ t('Достижение цели подтверждает её владелец.') }}</p>
    <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      <label>{{ t('Результат') }} <input v-model.trim="draft.title" class="mt-1 w-full rounded border border-control bg-background p-2" required maxlength="200" :placeholder="t('Например, сократить время ответа до 2 ч')" />
      </label>
      <label>{{ t('Квартал') }} <input v-model.trim="draft.quarter" required pattern="[1-9][0-9]{3}-Q[1-4]" placeholder="2027-Q1" :title="t('Год и квартал, например 2027-Q1')" class="mt-1 w-full rounded border border-control bg-background p-2" />
      </label>
      <label>{{ t('Статус') }} <DevSelect v-model="draft.state" :options="STATE_OPTIONS" :aria-label="t('Статус')" class="mt-1 h-9 w-full text-sm" />
      </label>
      <label>{{ t('Оценка риска') }} <DevSelect v-model="draft.health" :options="HEALTH_OPTIONS" :aria-label="t('Оценка риска')" class="mt-1 h-9 w-full text-sm" />
      </label>
    </div>
    <fieldset>
      <legend class="mb-1">{{ t('Связанные проекты') }}</legend>
      <div class="grid max-h-40 gap-1 overflow-y-auto md:grid-cols-2">
        <label v-for="p in projects" :key="p.id" class="flex items-center gap-2">
          <input v-model="draft.projectIds" type="checkbox" :value="p.id" />
          <span class="truncate">{{ p.title }}</span>
        </label>
        <span v-if="!projects.length" class="text-muted-foreground">{{ t('Нет доступных проектов') }}</span>
      </div>
    </fieldset>
    <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
    <div class="flex gap-2">
      <Button type="submit" variant="default" size="sm" :disabled="saving || !draft.title">{{ saving ? t('Сохранение…') : t('Сохранить цель') }}</Button>
      <Button type="button" variant="outline" size="sm" :disabled="saving" @click="emit('cancel')">{{ t('Отмена') }}</Button>
    </div>
  </form>
</template>
