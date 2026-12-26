<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { computed, ref, watch } from 'vue';
import { api, type ReportSubscription, type SubscriptionFreq, type SavedReport } from '../api';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Loader2, AlertTriangle, Trash2, Mail, Play, Pause } from '@/components/icons';

// Рассылка отчёта: список подписок этого отчёта и форма новой.
// Считает и шлёт воркер (report-subscriptions.ts) — здесь только управление.
const props = defineProps<{ open: boolean; report: SavedReport | null }>();
const emit = defineEmits<{ (e: 'update:open', v: boolean): void }>();

const all = ref<ReportSubscription[]>([]);
const loading = ref(false);
const error = ref('');
const busyId = ref<number | null>(null);

// Форма новой подписки.
const recipients = ref('');
const freq = ref<SubscriptionFreq>('weekly');
const interval = ref(1);
const creating = ref(false);

const mine = computed<ReportSubscription[]>(
  () => all.value.filter((s) => s.reportId === props.report?.id),
);

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    all.value = await api.reportSubscriptions();
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Не удалось загрузить рассылки';
  } finally {
    loading.value = false;
  }
}

watch(() => props.open, (isOpen) => { if (isOpen) void load(); }, { immediate: true });

/** Адреса из строки: запятая, точка с запятой или перевод строки. */
function parseRecipients(raw: string): string[] {
  return raw.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
}

async function create(): Promise<void> {
  const to = parseRecipients(recipients.value);
  const reportId = props.report?.id;
  if (reportId == null) return;
  if (to.length === 0) {
    error.value = 'Укажите хотя бы один адрес.';
    return;
  }
  creating.value = true;
  error.value = '';
  try {
    await api.createReportSubscription({
      reportId, recipients: to, schedule: { freq: freq.value, interval: interval.value },
    });
    recipients.value = '';
    await load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Не удалось создать рассылку';
  } finally {
    creating.value = false;
  }
}

async function toggle(s: ReportSubscription): Promise<void> {
  busyId.value = s.id;
  try {
    await api.setReportSubscriptionActive(s.id, !s.isActive);
    await load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Не удалось изменить рассылку';
  } finally {
    busyId.value = null;
  }
}

async function remove(s: ReportSubscription): Promise<void> {
  if (!(await confirmAction(`Удалить рассылку на ${s.recipients.join(', ')}?`, {'effect': 'Автоматическая рассылка отчёта прекратится.', 'scope': 'Выбранная подписка; уже отправленные письма останутся у получателей.', 'undo': 'Подписку можно создать заново.'}))) return;
  busyId.value = s.id;
  try {
    await api.deleteReportSubscription(s.id);
    await load();
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Не удалось удалить рассылку';
  } finally {
    busyId.value = null;
  }
}

const FREQ_LABEL: Record<SubscriptionFreq, string> = {
  daily: 'дн.', weekly: 'нед.', monthly: 'мес.',
};
function scheduleLabel(s: ReportSubscription): string {
  return `раз в ${s.schedule.interval} ${FREQ_LABEL[s.schedule.freq]}`;
}

const DATE_TIME = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
});
function when(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : DATE_TIME.format(d);
}
</script>

<template>
  <Dialog :open="open" @update:open="(v) => emit('update:open', v)">
    <DialogContent class="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Рассылка отчёта</DialogTitle>
        <DialogDescription>
          {{ report?.name || '—' }} — письмо с таблицей уходит получателям по расписанию.
        </DialogDescription>
      </DialogHeader>

      <div
        v-if="error"
        class="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
      >
        <AlertTriangle class="mt-0.5 size-4 shrink-0" />
        <span>{{ error }}</span>
      </div>

      <div v-if="loading" class="grid place-items-center py-8 text-sm text-muted-foreground">
        <Loader2 class="mb-2 size-5 animate-spin text-primary" />
        Загружаем…
      </div>

      <ul v-else-if="mine.length" class="min-w-0 space-y-1.5">
        <li
          v-for="s in mine"
          :key="s.id"
          class="min-w-0 rounded-lg border border-border px-3 py-2"
          :class="s.isActive ? '' : 'opacity-60'"
        >
          <div class="flex min-w-0 items-center gap-2">
            <Mail class="size-4 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate text-sm text-foreground" :title="s.recipients.join(', ')">
              {{ s.recipients.join(', ') }}
            </span>
            <Badge variant="secondary" class="shrink-0 font-normal">{{ scheduleLabel(s) }}</Badge>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="shrink-0 text-muted-foreground hover:text-foreground"
              :disabled="busyId === s.id"
              :title="s.isActive ? 'Приостановить' : 'Возобновить'"
              :aria-label="s.isActive ? 'Приостановить' : 'Возобновить'"
              @click="toggle(s)"
            >
              <Pause v-if="s.isActive" class="size-3.5" />
              <Play v-else class="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              class="shrink-0 text-muted-foreground hover:text-destructive"
              :disabled="busyId === s.id"
              title="Удалить рассылку"
              aria-label="Удалить рассылку"
              @click="remove(s)"
            >
              <Trash2 class="size-3.5" />
            </Button>
          </div>
          <p class="mt-1 pl-6 text-[11px] text-muted-foreground">
            следующая {{ when(s.nextRunAt) }} · последняя {{ when(s.lastRunAt) }}
          </p>
          <!-- Ошибку показываем явно: без неё рассылка молча не работает, и
               человек узнаёт об этом только по отсутствию письма. -->
          <p v-if="s.lastError" class="mt-0.5 pl-6 text-[11px] leading-snug text-destructive">
            последняя отправка не удалась: {{ s.lastError }}
          </p>
        </li>
      </ul>

      <p v-else class="py-2 text-sm text-muted-foreground">
        Рассылок пока нет. Добавьте адрес и период — отчёт начнёт приходить сам.
      </p>

      <div class="min-w-0 space-y-2 border-t border-border pt-3">
        <Label for="sub-to" class="text-xs font-medium text-muted-foreground">Кому</Label>
        <Input
          id="sub-to"
          v-model="recipients"
          placeholder="ivanov@example.com, petrov@example.com"
        />
        <div class="flex min-w-0 flex-wrap items-end gap-2">
          <div class="w-24 space-y-1">
            <Label for="sub-int" class="text-xs font-medium text-muted-foreground">Раз в</Label>
            <Input id="sub-int" v-model.number="interval" type="number" min="1" max="52" />
          </div>
          <div class="min-w-[8rem] flex-1 space-y-1">
            <Label class="text-xs font-medium text-muted-foreground">Период</Label>
            <Select v-model="freq">
              <SelectTrigger class="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="daily">дней</SelectItem>
                <SelectItem value="weekly">недель</SelectItem>
                <SelectItem value="monthly">месяцев</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button :disabled="creating" @click="create">
            <Loader2 v-if="creating" class="size-4 animate-spin" />
            <Mail v-else class="size-4" />
            Добавить
          </Button>
        </div>
        <p class="text-[11px] leading-snug text-muted-foreground">
          Первое письмо уйдёт через один период. Отчёт считается правами того, кто
          создал рассылку — получатели увидят те же записи, что и он.
        </p>
      </div>
    </DialogContent>
  </Dialog>
</template>
