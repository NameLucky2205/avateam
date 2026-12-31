<script setup lang="ts">
// Диалог создания и редактирования замысла (GitLab #399, Figma 461:5596).
import { computed, ref, watch } from 'vue';
import type { CreateIdeaPayload, DevIdeaItem } from '../api/dev-ideas';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Plus, Trash2 } from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{
  open: boolean;
  projectId: number;
  editing?: DevIdeaItem | null;
  saving?: boolean;
}>();

const emit = defineEmits<{
  'update:open': [value: boolean];
  save: [payload: CreateIdeaPayload];
}>();

const title = ref('');
const summary = ref('');
const problem = ref('');
const audience = ref('');
const audienceNote = ref('');
const successCriteria = ref('');
const sourceLabel = ref('');
const estimateHint = ref('');
const status = ref<'draft' | 'discussing' | 'ready'>('discussing');
const options = ref<Array<{ title: string; details: string; estimateHint: string }>>([]);
const isDecided = computed(() =>
  props.editing != null
  && (props.editing.status === 'accepted' || props.editing.status === 'postponed' || props.editing.status === 'rejected'),
);

watch(() => [props.open, props.editing] as const, ([isOpen, item]) => {
  if (!isOpen) return;
  if (item) {
    title.value = item.title;
    summary.value = item.summary;
    problem.value = item.problem;
    audience.value = item.audience;
    audienceNote.value = item.audienceNote;
    successCriteria.value = item.successCriteria;
    sourceLabel.value = item.sourceLabel;
    estimateHint.value = item.estimateHint;
    status.value = item.status === 'draft' || item.status === 'ready' ? item.status : 'discussing';
    options.value = [];
  } else {
    title.value = '';
    summary.value = '';
    problem.value = '';
    audience.value = '';
    audienceNote.value = '';
    successCriteria.value = '';
    sourceLabel.value = '';
    estimateHint.value = '';
    status.value = 'discussing';
    options.value = [
      { title: '', details: '', estimateHint: '' },
      { title: '', details: '', estimateHint: '' },
    ];
  }
}, { immediate: true });

function addOptionRow(): void {
  if (options.value.length >= 8) return;
  options.value.push({ title: '', details: '', estimateHint: '' });
}

function removeOptionRow(idx: number): void {
  options.value.splice(idx, 1);
}

function submit(): void {
  if (!title.value.trim()) return;
  const cleanOptions = options.value
    .map((o) => ({ title: o.title.trim(), details: o.details.trim(), estimateHint: o.estimateHint.trim() }))
    .filter((o) => o.title.length > 0);
  const includeStatus = !props.editing || (!isDecided.value && status.value !== props.editing.status);
  emit('save', {
    projectId: props.projectId,
    title: title.value.trim(),
    summary: summary.value.trim(),
    problem: problem.value.trim(),
    audience: audience.value.trim(),
    audienceNote: audienceNote.value.trim(),
    successCriteria: successCriteria.value.trim(),
    sourceLabel: sourceLabel.value.trim(),
    estimateHint: estimateHint.value.trim(),
    ...(includeStatus ? { status: status.value } : {}),
    ...(props.editing ? {} : { options: cleanOptions }),
  });
}
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent class="max-h-[90vh] overflow-y-auto sm:max-w-xl" data-test="idea-dialog">
      <DialogHeader>
        <DialogTitle>{{ editing ? t('Править замысел') : t('Новый замысел') }}</DialogTitle>
        <DialogDescription> {{ t('Зафиксируйте проблему, для кого это и как поймёте успех — задачи и эпик появятся только после решения «делаем».') }} </DialogDescription>
      </DialogHeader>

      <form class="flex flex-col gap-3" @submit.prevent="submit">
        <div class="flex flex-col gap-1">
          <label for="idea-title" class="text-xs font-medium text-muted-foreground">{{ t('Название замысла *') }}</label>
          <Input id="idea-title" v-model="title" required maxlength="240" :placeholder="t('Например: Выгрузка для аудита заказчика')" />
        </div>

        <div class="flex flex-col gap-1">
          <label for="idea-summary" class="text-xs font-medium text-muted-foreground">{{ t('Коротко для списка') }}</label>
          <Input id="idea-summary" v-model="summary" maxlength="600" :placeholder="t('Одно предложение: что болит и зачем обсуждаем')" />
        </div>

        <div class="flex flex-col gap-1">
          <label for="idea-problem" class="text-xs font-medium text-muted-foreground">{{ t('Проблема') }}</label>
          <textarea
            id="idea-problem"
            v-model="problem"
            rows="3"
            maxlength="4000"
            class="w-full rounded-md border border-control bg-background px-3 py-2 text-sm text-foreground outline-none focus-visible:focus-ring"
            :placeholder="t('Какая ситуация сейчас и сколько времени или денег на ней теряется')"
          />
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <div class="flex flex-col gap-1">
            <label for="idea-audience" class="text-xs font-medium text-muted-foreground">{{ t('Для кого') }}</label>
            <Input id="idea-audience" v-model="audience" maxlength="500" :placeholder="t('Заказчики, команда, роль')" />
          </div>
          <div class="flex flex-col gap-1">
            <label for="idea-source" class="text-xs font-medium text-muted-foreground">{{ t('Откуда пришло') }}</label>
            <Input id="idea-source" v-model="sourceLabel" maxlength="200" :placeholder="t('Совещание, 3 обращения, поддержка')" />
          </div>
        </div>

        <div class="flex flex-col gap-1">
          <label for="idea-success" class="text-xs font-medium text-muted-foreground">{{ t('Как поймём, что сработало') }}</label>
          <Input id="idea-success" v-model="successCriteria" maxlength="2000" :placeholder="t('Заказчик выгружает сам, запросов к нам нет')" />
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <div class="flex flex-col gap-1">
            <label for="idea-estimate" class="text-xs font-medium text-muted-foreground">{{ t('Ориентир оценки') }}</label>
            <Input id="idea-estimate" v-model="estimateHint" maxlength="80" :placeholder="t('~5–21 оч.')" />
          </div>
          <div v-if="!isDecided" class="flex flex-col gap-1">
            <label for="idea-status" class="text-xs font-medium text-muted-foreground">{{ t('Состояние') }}</label>
            <Select
              :model-value="status"
              @update:model-value="(v) => { if (v === 'draft' || v === 'discussing' || v === 'ready') status = v; }"
            >
              <SelectTrigger id="idea-status" :aria-label="t('Состояние')">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="draft">{{ t('Сырое') }}</SelectItem>
                <SelectItem value="discussing">{{ t('Обсуждаем') }}</SelectItem>
                <SelectItem value="ready">{{ t('Ждёт решения') }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div v-if="!editing" class="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3">
          <div class="flex items-center justify-between">
            <span class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Варианты реализации (необязательно)') }}</span>
            <Button type="button" size="sm" variant="ghost" class="h-7 px-2 text-xs" @click="addOptionRow">
              <Plus class="size-3.5" /> {{ t('Вариант') }} </Button>
          </div>
          <div v-for="(opt, idx) in options" :key="idx" class="flex flex-col gap-1.5 rounded-md border border-border bg-card p-2">
            <div class="flex items-center gap-2">
              <Input v-model="opt.title" maxlength="240" :placeholder="t('Вариант {v0}: например, Отчёт в разделе «Отчёты»', { v0: t('А,Б,В,Г,Д,Е,Ж,З').split(',')[idx] ?? idx + 1 })" />
              <Button type="button" size="sm" variant="ghost" class="h-8 w-8 shrink-0 p-0 text-muted-foreground" :aria-label="t('Убрать вариант')" @click="removeOptionRow(idx)">
                <Trash2 class="size-3.5" />
              </Button>
            </div>
            <div class="grid gap-2 sm:grid-cols-2">
              <Input v-model="opt.estimateHint" maxlength="80" :placeholder="t('Оценка, например ~5 очков')" />
              <Input v-model="opt.details" maxlength="600" :placeholder="t('Пояснение: руками по кнопке · спринт 24')" />
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" :disabled="saving" @click="emit('update:open', false)">{{ t('Отмена') }}</Button>
          <Button type="submit" :disabled="saving || !title.trim()" data-test="idea-save-btn">
            {{ saving ? t('Сохраняем…') : editing ? t('Сохранить') : t('Создать замысел') }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
