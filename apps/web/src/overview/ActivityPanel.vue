<script setup lang="ts">
// Те же входящие, что в «Каналах», с одинаковой проверкой прав и фильтрами.
import { ref, watch } from 'vue';
import type { CommunicationQueueEntry, CommunicationQueuePage } from '@avateam/shared';
import { req } from '../http';
import { incomingWindow } from '../channels/communication-view';
import type { DateRange } from './overview-range';
import { sectionOpen } from '../auth';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { SOFT_TONES } from '@/components/ui/soft-tones';
import { GlassIcon } from '@/components/icons';
import { formatActivityTime } from './overview-format';
import { t as tr } from '@/i18n';

const props = defineProps<{ teamId?: number | null; range: DateRange }>();
const emit = defineEmits<{
  (e: 'open-record', id: number): void;
  (e: 'all'): void;
}>();

const entries = ref<CommunicationQueueEntry[]>([]);
const loading = ref(false);
const closed = ref(false);
const failure = ref('');
let generation = 0;

async function load(): Promise<void> {
  const request = ++generation;
  entries.value = [];
  failure.value = '';
  loading.value = false;
  closed.value = !sectionOpen('channels');
  if (closed.value) return;
  loading.value = true;
  try {
    const { from, to } = incomingWindow(props.range);
    const query = new URLSearchParams({ status: 'all', direction: 'in', from, to, limit: '12', offset: '0' });
    if (props.teamId != null) query.set('teamId', String(props.teamId));
    const page = await req<CommunicationQueuePage>(`/api/inbound/queue?${query}`, undefined, { timeoutMs: 30_000 });
    if (request === generation) entries.value = page.entries;
  } catch (e) {
    if (request !== generation) return;
    const message = e instanceof Error ? e.message : tr('Не удалось загрузить входящие');
    closed.value = /закрыт|403|Недостаточно прав/i.test(message);
    if (!closed.value) failure.value = message;
  } finally {
    if (request === generation) loading.value = false;
  }
}

watch(
  [() => props.teamId, () => props.range.dateFrom, () => props.range.dateTo],
  () => { void load(); },
  { immediate: true },
);
defineExpose({ reload: load });

type Channel = 'email' | 'telegram' | 'whatsapp' | 'max' | 'phone';
interface ChannelMeta { label: string; tone: string; dot: string }
// Тонированные бейджи ДС (SOFT_TONES) гарантируют контраст ≥ 4.5:1 в светлой и тёмной темах
// (белый текст поверх #25d366/#f0ad4e/#2aabee давал 1.9–2.6:1 и не читался).
const CHANNEL_META: Record<Channel, ChannelMeta> = {
  email: { label: 'Email', tone: SOFT_TONES.data1, dot: 'bg-[var(--color-data-1)]' },
  telegram: { label: 'Telegram', tone: SOFT_TONES.data5, dot: 'bg-[var(--color-data-5)]' },
  whatsapp: { label: 'WhatsApp', tone: SOFT_TONES.data2, dot: 'bg-[var(--color-data-2)]' },
  max: { label: 'MAX', tone: SOFT_TONES.data7, dot: 'bg-[var(--color-data-7)]' },
  phone: { label: tr('Телефон'), tone: SOFT_TONES.data3, dot: 'bg-[var(--color-data-3)]' },
};
const CHANNEL_FALLBACK: ChannelMeta = { label: tr('Канал'), tone: SOFT_TONES.neutral, dot: 'bg-muted-foreground' };
function channelMeta(ch: string): ChannelMeta {
  return CHANNEL_META[ch as Channel] ?? { ...CHANNEL_FALLBACK, label: ch || CHANNEL_FALLBACK.label };
}
function entryTitle(e: CommunicationQueueEntry): string {
  return e.contact?.title.trim() || e.recordTitle?.trim() || tr('Без названия');
}
function entryText(e: CommunicationQueueEntry): string {
  const t = (e.text ?? '').trim();
  if (!t) return '—';
  return t.length > 120 ? t.slice(0, 120) + '…' : t;
}
</script>

<template>
  <Card class="flex max-h-[640px] flex-col p-5">
    <div class="mb-4 flex items-center gap-2.5">
      <GlassIcon name="ai" :size="22" />
      <h3 class="text-sm font-semibold text-foreground">{{ tr('Последняя активность · входящие') }}</h3>
      <Button v-if="!closed" type="button" variant="link" size="xs" class="ml-auto h-auto min-h-6 shrink-0 px-1.5 py-0 text-xs" @click="emit('all')">{{ tr('Вся лента →') }}</Button>
    </div>

    <p v-if="loading" class="py-5 text-center text-sm text-muted-foreground" role="status">{{ tr('Загружаем входящие…') }}</p>
    <p v-else-if="failure" class="py-5 text-center text-sm text-[var(--tone-danger-fg)]" role="alert">
      {{ failure }} <Button type="button" variant="link" size="xs" class="h-auto min-h-6 px-1 py-0 text-sm text-[var(--tone-danger-fg)] underline" @click="load">{{ tr('Повторить') }}</Button>
    </p>
    <ul v-else-if="entries.length" class="-mr-1 flex-1 space-y-2 overflow-y-auto pr-1">
      <li v-for="e in entries" :key="e.actionId">
        <Button
          type="button"
          variant="outline"
          class="block h-auto min-w-0 w-full rounded-[var(--radius-surface-card)] px-3 py-2.5 text-left font-normal whitespace-normal hover:bg-row-hover focus-visible:focus-ring-inset"
          @click="emit('open-record', e.recordId)"
        >
          <div class="flex items-center gap-2">
            <span
              class="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-semibold leading-4"
              :class="channelMeta(e.channel).tone"
            >
              <span class="size-1.5 shrink-0 rounded-full" :class="channelMeta(e.channel).dot" aria-hidden="true"></span>
              {{ channelMeta(e.channel).label }}
            </span>
            <span class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{{ entryTitle(e) }}</span>
            <span class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ formatActivityTime(e.occurredAt) }}</span>
          </div>
          <p class="mt-1 line-clamp-2 text-xs text-muted-foreground">{{ entryText(e) }}</p>
        </Button>
      </li>
    </ul>

    <div v-else class="grid flex-1 place-items-center px-3 py-10 text-center">
      <div>
        <GlassIcon name="inbox" :size="44" class="mx-auto mb-3" />
        <p class="text-sm font-medium text-foreground">{{ closed ? tr('Раздел «Каналы» закрыт') : tr('Пока тихо') }}</p>
        <p class="mt-1 text-xs text-muted-foreground">
          {{ closed
            ? tr('Доступ к каналам выдаёт администратор — здесь пусто не потому, что писем нет.')
            : tr('Входящих за выбранный период нет. Выберите более длинный период или откройте всю ленту.') }}
        </p>
      </div>
    </div>
  </Card>
</template>
