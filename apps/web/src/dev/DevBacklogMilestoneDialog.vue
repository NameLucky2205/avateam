<script setup lang="ts">
// «В веху»: выбрать веху проекта для одной задачи или пачки — или завести новую (GitLab #380).
// У проекта в составе продукта здесь же — релизы продукта (GitLab #386).
import { computed, ref, watch } from 'vue';
import type { BacklogMilestone, BacklogVelocity, ReleaseHead } from '../api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ddmm, milestoneForecast, tasksText } from './backlog-rows';
import { releaseOption } from './product-release';
import { t } from '@/i18n';

const props = defineProps<{
  open: boolean;
  /** «ERP-434» или «5 задач». */
  subject: string;
  milestones: readonly BacklogMilestone[];
  velocity: BacklogVelocity | null;
  currentId: number | null;
  releases?: readonly ReleaseHead[];
  /** Нынешний релиз единственной выбранной задачи. */
  currentReleaseId?: number | null;
  submitting: boolean;
}>();
const emit = defineEmits<{
  (e: 'update:open', open: boolean): void;
  (e: 'submit', choice: { id: number | null } | { title: string; dueAt: string | null } | { releaseId: number }): void;
}>();

const picked = ref<'none' | 'new' | number | `release-${number}`>('new');
const pickedRelease = computed(() => props.releases?.find((r) => picked.value === `release-${r.id}`) ?? null);
const title = ref('');
const dueAt = ref('');
watch(() => props.open, (open) => {
  if (!open) return;
  picked.value = props.currentId ?? props.milestones[0]?.id ?? 'new';
  title.value = '';
  dueAt.value = '';
}, { immediate: true });

const ready = computed(() => (pickedRelease.value ? pickedRelease.value.id !== props.currentReleaseId : picked.value === 'new' ? title.value.trim().length > 0 : picked.value !== props.currentId));
function submit(): void {
  if (!ready.value || props.submitting) return;
  if (pickedRelease.value) emit('submit', { releaseId: pickedRelease.value.id });
  else if (picked.value === 'new') emit('submit', { title: title.value.trim(), dueAt: dueAt.value || null });
  else emit('submit', { id: typeof picked.value === 'number' ? picked.value : null });
}
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="sm:max-w-lg">
      <DialogHeader><DialogTitle>{{ releases?.length ? t('В веху или релиз') : t('В какую веху') }} · {{ subject }}</DialogTitle></DialogHeader>
      <form id="backlog-milestone-form" class="flex flex-col gap-3 text-sm" @submit.prevent="submit">
        <div class="flex max-h-72 flex-col gap-1 overflow-y-auto" role="radiogroup" :aria-label="t('Веха')">
          <label v-for="m in milestones" :key="m.id" class="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent/50">
            <input v-model="picked" type="radio" name="backlog-milestone" class="mt-0.5 accent-primary" :value="m.id" :data-test="`milestone-${m.id}`" />
            <span class="min-w-0 flex-1">
              <span class="block truncate font-medium">{{ m.title }}{{ m.dueAt ? t(' · до {v0}', { v0: ddmm(m.dueAt) }) : '' }}</span>
              <span class="block text-xs text-muted-foreground">{{ tasksText(m.openTasks) }} · {{ milestoneForecast(m, velocity).text }}</span>
            </span>
          </label>
          <label v-if="currentId != null" class="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent/50">
            <input v-model="picked" type="radio" name="backlog-milestone" class="accent-primary" value="none" data-test="milestone-none" /> {{ t('Без вехи') }} </label>
          <label class="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent/50">
            <input v-model="picked" type="radio" name="backlog-milestone" class="accent-primary" value="new" data-test="milestone-new" /> {{ t('Новая веха') }} </label>
        </div>
        <div v-if="picked === 'new'" class="flex flex-wrap gap-2">
          <Input v-model="title" class="min-w-40 flex-1" maxlength="200" :aria-label="t('Название вехи')" :placeholder="t('Что должно получиться')" data-test="milestone-title" />
          <label class="flex items-center gap-2 text-muted-foreground">{{ t('до') }} <Input v-model="dueAt" type="date" class="w-40" data-test="milestone-due" /></label>
        </div>
        <div v-if="releases?.length" class="flex max-h-52 flex-col gap-1 overflow-y-auto border-t border-border pt-2" role="radiogroup" :aria-label="t('Релиз продукта')">
          <p class="px-2 text-xs font-medium text-muted-foreground" data-test="milestone-releases">{{ t('Или в релиз продукта «') }}{{ releases[0]!.productName }}{{ t('» — веха не изменится') }}</p>
          <label v-for="r in releases" :key="`release-${r.id}`" class="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent/50">
            <input v-model="picked" type="radio" name="backlog-milestone" class="mt-0.5 accent-primary" :value="`release-${r.id}`" :data-test="`release-${r.id}`" />
            <span class="min-w-0 flex-1">
              <span class="block truncate font-medium">{{ releaseOption(r) }}</span>
              <span v-if="r.id === currentReleaseId" class="block text-xs text-muted-foreground">{{ t('задача уже в этом релизе') }}</span>
            </span>
          </label>
        </div>
      </form>
      <DialogFooter>
        <Button type="button" variant="outline" @click="emit('update:open', false)">{{ t('Отмена') }}</Button>
        <Button type="submit" form="backlog-milestone-form" data-test="milestone-submit" :disabled="!ready || submitting">{{ submitting ? t('Сохраняем…') : picked === 'new' ? t('Завести и назначить') : t('Назначить') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
