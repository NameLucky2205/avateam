<script setup lang="ts">
// Окно «Отложить» в «Разборе»: до даты или до ответа автора.
import { computed, ref, watch } from 'vue';
import { api, type IntakeItem } from '../api';
import { toast } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { dateInDays } from './intake-rows';
import { t } from '@/i18n';

const props = defineProps<{
  item: IntakeItem | null;
  taskKey: string;
  /** Подставить дату «через 2 недели». */
  preset: boolean;
}>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'done'): void }>();

const date = ref('');
const waitReply = ref(false);
const reason = ref('');
const submitting = ref(false);
const canSubmit = computed(() => Boolean(date.value.trim()) || waitReply.value);

watch(() => props.item, (item) => {
  if (!item) return;
  date.value = item.snoozedUntil ? item.snoozedUntil.slice(0, 10) : props.preset ? dateInDays(14) : '';
  waitReply.value = item.waitAuthorReply;
  reason.value = '';
}, { immediate: true });

async function submit(): Promise<void> {
  if (!props.item || !canSubmit.value || submitting.value) return;
  submitting.value = true;
  try {
    await api.devIntake.snooze(props.item.id, {
      snoozedUntil: date.value.trim() || null,
      waitAuthorReply: waitReply.value,
      ...(reason.value.trim() ? { reason: reason.value.trim() } : {}),
    });
    toast.success(t('Задача {v0} отложена', { v0: props.taskKey }));
    emit('done');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось отложить задачу'));
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <Dialog :open="item != null" @update:open="(v) => { if (!v) emit('close'); }">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{{ t('Отложить задачу') }} {{ taskKey }}</DialogTitle>
      </DialogHeader>
      <div class="flex flex-col gap-3 text-sm">
        <label class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted-foreground">{{ t('Вернуть в разбор с даты') }}</span>
          <input
            v-model="date"
            data-test="snooze-date"
            type="date"
            class="h-9 rounded-md border border-control bg-background px-2.5 text-sm outline-none focus:border-primary"
          />
        </label>

        <label class="flex items-center gap-2 text-sm">
          <input v-model="waitReply" data-test="snooze-wait-reply" type="checkbox" class="size-4 rounded border-control" />
          <span>{{ t('До ответа автора в GitLab') }}</span>
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted-foreground">{{ t('Комментарий (необязательно)') }}</span>
          <textarea
            v-model="reason"
            rows="2"
            :placeholder="t('Чего ждём…')"
            class="rounded-md border border-control bg-background p-2 text-sm outline-none focus:border-primary"
          />
        </label>
      </div>
      <DialogFooter>
        <Button variant="outline" @click="emit('close')">{{ t('Отмена') }}</Button>
        <Button data-test="snooze-submit" :disabled="!canSubmit || submitting" @click="submit">
          {{ submitting ? t('Сохраняем…') : t('Отложить') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
