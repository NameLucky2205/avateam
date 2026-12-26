<script setup lang="ts">
// Завести из «Бэклога» задачу или спринт (GitLab #380). Доску спрашиваем, только
// когда их у проекта несколько: первую попавшуюся не подставляем, как и «Разбор».
import { computed, ref, watch } from 'vue';
import type { Board } from '../api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import DevSelect from './DevSelect.vue';
import { t } from '@/i18n';

const props = defineProps<{
  kind: 'task' | 'sprint' | null;
  boards: readonly Board[];
  /** Доска, которую человек выбирал в прошлый раз. */
  lastBoardId: number | null;
  submitting: boolean;
}>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'submit', value: { boardId: number; title: string; startsOn: string | null; endsOn: string | null }): void;
}>();

const title = ref('');
const boardId = ref<number | null>(null);
const startsOn = ref('');
const endsOn = ref('');
const boardOptions = computed(() => props.boards.map((b) => ({ value: b.id as number | null, label: b.name })));
watch(() => props.kind, (kind) => {
  if (!kind) return;
  title.value = '';
  startsOn.value = '';
  endsOn.value = '';
  const last = props.boards.find((b) => b.id === props.lastBoardId);
  boardId.value = props.boards.length === 1 ? props.boards[0]!.id : last?.id ?? null;
}, { immediate: true });

const datesWrong = computed(() => Boolean(startsOn.value && endsOn.value && endsOn.value < startsOn.value));
const ready = computed(() => title.value.trim().length > 0 && boardId.value !== null && !datesWrong.value);
function submit(): void {
  if (!ready.value || props.submitting || boardId.value === null) return;
  emit('submit', { boardId: boardId.value, title: title.value.trim(), startsOn: startsOn.value || null, endsOn: endsOn.value || null });
}
</script>

<template>
  <Dialog :open="kind != null" @update:open="(v) => { if (!v) emit('close'); }">
    <DialogContent class="sm:max-w-md">
      <DialogHeader><DialogTitle>{{ kind === 'sprint' ? t('Новый спринт') : t('Новая задача в бэклог') }}</DialogTitle></DialogHeader>
      <form id="backlog-create-form" class="flex flex-col gap-3 text-sm" @submit.prevent="submit">
        <label class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted-foreground">{{ t('Название') }}</span>
          <Input v-model="title" maxlength="200" data-test="create-title" :placeholder="kind === 'sprint' ? t('Спринт 26') : t('Что нужно сделать')" />
        </label>
        <label v-if="boards.length > 1" class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted-foreground">{{ t('Доска') }}</span>
          <DevSelect
            v-model="boardId"
            :options="boardOptions"
            :placeholder="t('Выберите доску')"
            data-test="create-board"
            :aria-label="t('Доска')"
            class="h-9 w-full text-sm"
          />
        </label>
        <div v-if="kind === 'sprint'" class="flex flex-wrap gap-3">
          <label class="flex flex-1 flex-col gap-1"><span class="text-xs font-medium text-muted-foreground">{{ t('Начало') }}</span><Input v-model="startsOn" type="date" data-test="create-start" /></label>
          <label class="flex flex-1 flex-col gap-1"><span class="text-xs font-medium text-muted-foreground">{{ t('Конец') }}</span><Input v-model="endsOn" type="date" data-test="create-end" /></label>
        </div>
        <p v-if="datesWrong" role="alert" class="text-xs text-destructive">{{ t('Конец раньше начала') }}</p>
      </form>
      <DialogFooter>
        <Button type="button" variant="outline" @click="emit('close')">{{ t('Отмена') }}</Button>
        <Button type="submit" form="backlog-create-form" data-test="create-submit" :disabled="!ready || submitting">{{ submitting ? t('Сохраняем…') : t('Создать') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
