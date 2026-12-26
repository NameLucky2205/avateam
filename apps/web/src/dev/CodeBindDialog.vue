<script setup lang="ts">
// «Привязать» ветку или MR без задачи (GitLab #394). Своей привязки здесь нет: к задаче
// прикладывается последний коммит — той же ручкой, что «+ коммит» в карточке.
import { computed, ref, watch } from 'vue';
import { api } from '../api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/sonner';
import TaskRecordPicker from '../tasks/TaskRecordPicker.vue';
import { taskIdFrom, type PathRow } from './code-path';
import { t } from '@/i18n';

const props = defineProps<{
  /** Что привязываем; null — окно закрыто. */
  row: PathRow | null;
}>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'bound'): void }>();

const typed = ref('');
const picked = ref<number[]>([]);
const saving = ref(false);
const problem = ref('');

watch(() => props.row?.key, () => { typed.value = ''; picked.value = []; problem.value = ''; });
watch([typed, picked], () => { problem.value = ''; });
const target = computed(() => (typed.value.trim() ? taskIdFrom(typed.value) : picked.value[0] ?? null));

async function bind(): Promise<void> {
  const commit = props.row?.bind;
  if (!commit || target.value === null || saving.value) return;
  saving.value = true;
  problem.value = '';
  try {
    await api.attachCommit(target.value, { url: commit.url, ...(commit.title ? { title: commit.title } : {}) });
    toast.success(t('Код привязан к задаче'));
    emit('bound');
  } catch (e) {
    problem.value = e instanceof Error && e.message ? e.message : t('Не удалось привязать код');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Dialog :open="row !== null" @update:open="(v) => { if (!v) emit('close'); }">
    <DialogContent class="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle class="break-words">{{ t('Привязать к задаче') }}</DialogTitle>
        <DialogDescription class="break-words">{{ row?.title }}</DialogDescription>
      </DialogHeader>
      <form id="code-bind" class="grid gap-3 text-sm" @submit.prevent="bind">
        <label class="grid gap-1 text-xs text-muted-foreground"> {{ t('Номер задачи') }} <Input v-model="typed" data-test="code-bind-number" autocomplete="off" :placeholder="t('AVA-123 или 123')" />
        </label>
        <p v-if="typed.trim() && target === null" class="text-xs text-destructive">{{ t('Нужен номер задачи: 123 или AVA-123.') }}</p>
        <TaskRecordPicker v-if="!typed.trim()" v-model="picked" :types="['task']" :label="t('или найдите по названию')" />
        <p class="text-xs text-muted-foreground"> {{ t('К задаче приложится последний коммит. Чтобы следующие коммиты и статус шли за кодом сами, добавьте ключ задачи в имя ветки или название MR.') }} </p>
        <p v-if="problem" role="alert" class="text-xs text-destructive">{{ problem }}</p>
      </form>
      <DialogFooter>
        <Button variant="outline" @click="emit('close')">{{ t('Отмена') }}</Button>
        <Button type="submit" form="code-bind" data-test="code-bind-submit" :disabled="target === null || saving">{{ saving ? t('Привязываю…') : t('Привязать') }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
