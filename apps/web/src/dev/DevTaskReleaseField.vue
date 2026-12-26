<script setup lang="ts">
// Строка «Релиз продукта» в карточке задачи (GitLab #386). Появляется, только если
// задача уже в релизе или её можно в него поставить; иначе карточка прежняя.
import { computed, ref, watch } from 'vue';
import { api } from '../api';
import type { TaskReleaseInfo } from '../api/dev-product-releases';
import { Flag } from '@/components/icons';
import { toast } from '@/components/ui/sonner';
import DevSelect from './DevSelect.vue';
import { releaseOption } from './product-release';
import { t } from '@/i18n';

const props = defineProps<{ recordId: number }>();
const emit = defineEmits<{ (e: 'changed'): void }>();

const info = ref<TaskReleaseInfo | null>(null);
const saving = ref(false);
let request = 0;
async function load(): Promise<void> {
  const current = ++request;
  try {
    const result = await api.devProductReleases.ofTask(props.recordId);
    if (current === request) info.value = result;
  } catch {
    // Строка — дополнение к карточке: без неё остальное работает как раньше.
    if (current === request) info.value = null;
  }
}
watch(() => props.recordId, () => { info.value = null; void load(); }, { immediate: true });

const release = computed(() => info.value?.release ?? null);
const editable = computed(() => info.value?.canChange === true && !release.value?.viaBoard && !release.value?.closedAt);
const unlisted = computed(() => release.value !== null && !info.value!.choices.some((c) => c.id === release.value!.id));

const releaseOptions = computed<Array<{ value: number | null; label: string }>>(() => {
  const list: Array<{ value: number | null; label: string }> = [{ value: null, label: t('Не выбран') }];
  if (release.value && unlisted.value) {
    list.push({ value: release.value.id, label: releaseOption(release.value) });
  }
  for (const c of info.value?.choices ?? []) {
    list.push({ value: c.id, label: releaseOption(c) });
  }
  return list;
});

async function pick(next: number | null): Promise<void> {
  const prev = release.value?.id ?? null;
  if (next === prev || saving.value) return;
  saving.value = true;
  try {
    // Человек видит прежний релиз и сам выбрал другой — это и есть явный перенос.
    await api.devProductReleases.setTasks([props.recordId], next, { move: true });
    await load();
    emit('changed');
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t('Не удалось изменить релиз'));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div v-if="info && (release || info.choices.length)" class="flex items-center gap-3" data-test="product-release-row">
    <span class="flex w-36 shrink-0 items-center gap-1.5 text-muted-foreground" :title="t('Релиз продукта, в который войдёт задача')">
      <Flag class="size-3.5" /> {{ t('Релиз продукта') }} </span>
    <DevSelect
      v-if="editable"
      :model-value="release?.id ?? null"
      :options="releaseOptions"
      :disabled="saving"
      :aria-label="t('Релиз продукта')"
      data-test="product-release-select"
      class="h-7 w-auto min-w-0 max-w-full border-transparent bg-transparent px-1.5 text-sm shadow-none hover:border-control"
      @update:model-value="pick"
    />
    <span
      v-else class="min-w-0 truncate text-sm text-muted-foreground" data-test="product-release-text"
      :title="release?.viaBoard ? t('Задача стоит на доске релиза — убрать её можно там') : undefined"
    >{{ release ? `${releaseOption(release)}${release.closedAt ? t(' · закрыт') : ''}` : '—' }}</span>
  </div>
</template>
