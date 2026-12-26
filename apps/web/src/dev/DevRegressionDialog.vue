<script setup lang="ts">
/*
 * Диалог «Сломалось в релизе» для закрытой задачи (GitLab #416):
 * переоткрыть задачу или завести новый баг в Разбор / Бэклог с автоподстановкой
 * сломавшего релиза (brokenInReleaseId) и связью rel.
 */
import { computed, ref, watch } from 'vue';
import { api, type ReleaseHead, type ReportRegressionResult } from '../api';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/sonner';
import { Bug, RotateCcw } from '@/components/icons';
import DevSelect from './DevSelect.vue';
import { releaseOption } from './product-release';
import { SEVERITY_OPTIONS } from './intake-rows';
import { t } from '@/i18n';

const props = defineProps<{
  open: boolean;
  recordId: number;
  taskTitle: string;
  projectId?: number | null;
}>();

const emit = defineEmits<{
  (e: 'update:open', value: boolean): void;
  (e: 'submitted', result: ReportRegressionResult): void;
}>();

const mode = ref<'create_bug' | 'reopen'>('create_bug');
const title = ref('');
const description = ref('');
const severity = ref('high');
const destination = ref<'intake' | 'backlog'>('intake');
const releaseId = ref<number | null>(null);
const releases = ref<ReleaseHead[]>([]);
const detectedReleaseName = ref<string | null>(null);
const loadingReleases = ref(false);
const submitting = ref(false);

const releaseOptions = computed<Array<{ value: number | null; label: string }>>(() => [
  { value: null, label: t('Не указывать релиз') },
  ...releases.value.map((r) => ({ value: r.id, label: releaseOption(r) })),
]);

const severitySelectOptions = SEVERITY_OPTIONS.filter((o) => o.value !== '').map((o) => ({ ...o, label: t(o.label) }));
const destinationOptions: ReadonlyArray<{ value: 'intake' | 'backlog'; label: string }> = [
  { value: 'intake', label: t('В «Разбор» (входящие)') },
  { value: 'backlog', label: t('Сразу в «Бэклог»') },
];

async function initForm(): Promise<void> {
  mode.value = 'create_bug';
  title.value = t('Регрессия: {v0}', { v0: props.taskTitle }).slice(0, 500);
  description.value = '';
  severity.value = 'high';
  destination.value = 'intake';
  releaseId.value = null;
  detectedReleaseName.value = null;
  releases.value = [];

  loadingReleases.value = true;
  try {
    const [taskRel, list] = await Promise.all([
      typeof api.devProductReleases?.ofTask === 'function'
        ? api.devProductReleases.ofTask(props.recordId).catch(() => null)
        : Promise.resolve(null),
      typeof api.devProductReleases?.list === 'function'
        ? api.devProductReleases.list(props.projectId ?? null).catch(() => null)
        : Promise.resolve(null),
    ]);
    const items = new Map<number, ReleaseHead>();
    if (taskRel?.release) {
      items.set(taskRel.release.id, taskRel.release);
      releaseId.value = taskRel.release.id;
      detectedReleaseName.value = releaseOption(taskRel.release);
    }
    for (const r of list?.items ?? []) {
      if (!items.has(r.id)) items.set(r.id, r);
    }
    for (const r of taskRel?.choices ?? []) {
      if (!items.has(r.id)) items.set(r.id, r);
    }
    releases.value = [...items.values()];
  } finally {
    loadingReleases.value = false;
  }
}

watch(() => props.open, (isOpen) => {
  if (isOpen) void initForm();
}, { immediate: true });

async function submit(): Promise<void> {
  if (submitting.value || typeof api.devProductReleases?.reportRegression !== 'function') return;
  submitting.value = true;
  try {
    const result = await api.devProductReleases.reportRegression(props.recordId, {
      mode: mode.value,
      brokenInReleaseId: releaseId.value,
      ...(mode.value === 'create_bug' ? {
        title: title.value.trim() || undefined,
        severity: severity.value || undefined,
        destination: destination.value,
      } : {}),
      description: description.value.trim() || undefined,
    });
    emit('update:open', false);
    emit('submitted', result);
    if (result.mode === 'reopen') {
      toast.success(
        result.brokenInReleaseName
          ? t('Задача переоткрыта (сломалось в релизе {v0})', { v0: result.brokenInReleaseName })
          : t('Задача переоткрыта как регрессия'),
      );
    } else {
      toast.success(
        result.brokenInReleaseName
          ? t('Заведён баг #{v0} (сломалось в релизе {v1})', { v0: result.recordId, v1: result.brokenInReleaseName })
          : t('Заведён баг #{v0}', { v0: result.recordId }),
      );
    }
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось зафиксировать регрессию'));
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{{ t('Сломалось в релизе') }}</DialogTitle>
        <DialogDescription> {{ t('Зафиксируйте регрессию: новый баг запомнит релиз, который его сломал, и свяжется с этой задачей.') }} </DialogDescription>
      </DialogHeader>

      <form class="space-y-3" data-test="regression-dialog" @submit.prevent="submit">
        <div class="grid grid-cols-2 gap-2" role="group" :aria-label="t('Способ фиксации регрессии')">
          <Button
            type="button"
            variant="outline"
            size="default"
            :selected="mode === 'create_bug'"
            data-test="regression-mode-bug"
            :aria-pressed="mode === 'create_bug'"
            class="gap-1.5 px-2.5 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
            @click="mode = 'create_bug'"
          >
            <Bug class="size-3.5 shrink-0" aria-hidden="true" /> {{ t('Завести новый баг') }} </Button>
          <Button
            type="button"
            variant="outline"
            size="default"
            :selected="mode === 'reopen'"
            data-test="regression-mode-reopen"
            :aria-pressed="mode === 'reopen'"
            class="gap-1.5 px-2.5 text-xs [&_svg:not(.v5b-glass-icon)]:size-3.5"
            @click="mode = 'reopen'"
          >
            <RotateCcw class="size-3.5 shrink-0" aria-hidden="true" /> {{ t('Переоткрыть задачу') }} </Button>
        </div>

        <div class="space-y-1.5">
          <label class="block text-xs font-medium text-foreground"> {{ t('Релиз, в котором сломалось') }} <span v-if="detectedReleaseName" class="font-normal text-muted-foreground"> {{ t('· подставлен автоматически') }}</span>
          </label>
          <DevSelect
            v-model="releaseId"
            :options="releaseOptions"
            :disabled="loadingReleases"
            :aria-label="t('Релиз, в котором сломалось')"
            data-test="regression-release-select"
            class="h-8 w-full border-control bg-background px-2.5 text-xs"
          />
        </div>

        <template v-if="mode === 'create_bug'">
          <div class="space-y-1.5">
            <label for="regression-title" class="block text-xs font-medium text-foreground">{{ t('Заголовок бага') }}</label>
            <Input
              id="regression-title"
              v-model="title"
              maxlength="500"
              :placeholder="t('Что именно сломалось')"
              data-test="regression-title-input"
            />
          </div>

          <div class="grid grid-cols-2 gap-2">
            <div class="space-y-1.5">
              <label class="block text-xs font-medium text-foreground">{{ t('Серьёзность') }}</label>
              <DevSelect
                v-model="severity"
                :options="severitySelectOptions"
                :aria-label="t('Серьёзность бага')"
                data-test="regression-severity-select"
                class="h-8 w-full border-control bg-background px-2.5 text-xs"
              />
            </div>
            <div class="space-y-1.5">
              <label class="block text-xs font-medium text-foreground">{{ t('Куда положить') }}</label>
              <DevSelect
                v-model="destination"
                :options="destinationOptions"
                :aria-label="t('Куда положить баг')"
                data-test="regression-dest-select"
                class="h-8 w-full border-control bg-background px-2.5 text-xs"
              />
            </div>
          </div>
        </template>

        <div class="space-y-1.5">
          <label for="regression-desc" class="block text-xs font-medium text-foreground">{{ t('Описание / шаги воспроизведения') }}</label>
          <textarea
            id="regression-desc"
            v-model="description"
            rows="3"
            maxlength="4000"
            :placeholder="t('Опишите, как проявляется поломка')"
            data-test="regression-description-input"
            class="w-full rounded-md border border-control bg-background px-2.5 py-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:focus-ring"
          />
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" size="default" :disabled="submitting" @click="emit('update:open', false)">{{ t('Отмена') }}</Button>
          <Button type="submit" variant="default" size="default" :disabled="submitting" data-test="regression-submit">
            {{ submitting ? t('Сохраняем…') : (mode === 'reopen' ? t('Переоткрыть задачу') : t('Создать баг')) }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
