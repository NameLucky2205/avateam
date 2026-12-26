<script setup lang="ts">
// «Добавить в календарь»: время работы над записью — встречей в календаре.
//
// Жучок №173: пункт «Добавить в планировщик» спрашивал дату окном браузера
// (window.prompt) в формате «ДД.ММ.ГГГГ ЧЧ:ММ». Окно блокируется браузером
// и автоматикой, и выглядело это как «меню закрылось — ничего не произошло»;
// куда попадёт запись, не говорилось вовсе. Здесь обычный диалог с выбором
// даты и длительности, а подтверждение называет раздел — «Календарь».
import { ref, watch } from 'vue';
import { api } from '../api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/ui/sonner';
import { recordUrl } from './record-link';
import { dateTimeInputToIso, toDateTimeInput } from './record-detail';

const props = defineProps<{ open: boolean; recordId: number; title: string }>();
const emit = defineEmits<{ (e: 'update:open', v: boolean): void }>();

const DURATIONS = [15, 30, 60, 120] as const;
const DEFAULT_DURATION = 30;
const DEFAULT_HOUR = 10;

const startInput = ref('');
const minutes = ref<number>(DEFAULT_DURATION);
const saving = ref(false);

/** Завтра в 10:00 — заранее заполненное время, которое легко поправить. */
function tomorrowMorning(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(DEFAULT_HOUR, 0, 0, 0);
  return toDateTimeInput(d.toISOString());
}

watch(() => props.open, (open) => {
  if (!open) return;
  startInput.value = tomorrowMorning();
  minutes.value = DEFAULT_DURATION;
}, { immediate: true });

async function submit(): Promise<void> {
  const startIso = dateTimeInputToIso(startInput.value);
  if (!startIso) { toast.error('Укажите дату и время'); return; }
  const start = new Date(startIso);
  saving.value = true;
  try {
    await api.calendar.createMeeting({
      title: props.title || `Запись #${props.recordId}`,
      startAt: startIso,
      endAt: new Date(start.getTime() + minutes.value * 60_000).toISOString(),
      location: recordUrl(props.recordId),
    });
    toast.success(`Добавлено в «Календарь» на ${start.toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })}`, {
      description: 'Событие со ссылкой на эту запись — в разделе «Календарь».',
    });
    emit('update:open', false);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Не удалось добавить в календарь');
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="(v: boolean) => emit('update:open', v)">
    <DialogContent class="max-w-sm">
      <DialogHeader><DialogTitle>Добавить в календарь</DialogTitle></DialogHeader>
      <p class="text-xs text-muted-foreground">
        В вашем календаре появится событие «{{ title || `#${recordId}` }}» со ссылкой на запись.
      </p>
      <form class="flex flex-col gap-3" @submit.prevent="submit">
        <label class="flex flex-col gap-1 text-xs font-medium">
          Когда
          <input
            v-model="startInput"
            type="datetime-local"
            required
            class="h-9 rounded-md border border-input bg-transparent px-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </label>
        <label class="flex flex-col gap-1 text-xs font-medium">
          Сколько
          <select v-model.number="minutes" class="h-9 rounded-md border border-input bg-background px-2 text-sm">
            <option v-for="m in DURATIONS" :key="m" :value="m">{{ m < 60 ? `${m} минут` : `${m / 60} ч` }}</option>
          </select>
        </label>
        <div class="flex justify-end gap-2 border-t border-border pt-3">
          <Button type="button" variant="outline" :disabled="saving" @click="emit('update:open', false)">Отмена</Button>
          <Button type="submit" :disabled="saving || !startInput">{{ saving ? 'Добавляем…' : 'Добавить' }}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
</template>
