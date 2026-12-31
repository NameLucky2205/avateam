<script setup lang="ts">
/**
 * Полоса очереди над перепиской обращения.
 *
 * Обращение рождается без исполнителя (решение владельца 12.10.2026): здесь
 * видно, сколько оно ждёт, и одной кнопкой его берут в работу. Кто взял первым —
 * исполнитель; время от поступления до взятия — время реакции.
 *
 * Рядом — «Спам» (23.11.2026): реклама закрывается, и письма её отправителя
 * больше не становятся обращениями (helpdesk/spam.ts).
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Hand, MailWarning } from '@/components/icons';
import { confirmAction } from '@/lib/action-help';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { formatReaction } from '@avateam/shared';
import { req } from '../http';
import { ticketQueueState, type TicketQueueInput } from './ticket-queue';
import { formatDateTime } from './record-detail';
import { t } from '@/i18n';

const props = defineProps<{
  ticket: TicketQueueInput & { id: number };
  userId: number | null;
  canTake: boolean;
  supportLine?: 'l1' | 'l2';
}>();
const emit = defineEmits<{ (e: 'taken'): void; (e: 'spam'): void }>();

const supportLineLabel = computed(() => (props.supportLine === 'l2' ? t('2-я линия') : props.supportLine === 'l1' ? t('1-я линия') : null));

const TICK_MS = 30_000;
const now = ref(new Date());
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => { timer = setInterval(() => { now.value = new Date(); }, TICK_MS); });
onBeforeUnmount(() => { if (timer) clearInterval(timer); });

const state = computed(() => ticketQueueState(props.ticket, props.userId, now.value));
const taking = ref(false);

interface TakeAnswer { reactionSeconds: number | null; alreadyTaken: boolean; statusWarning?: string | null }

async function take(): Promise<void> {
  if (taking.value || !props.canTake) return;
  taking.value = true;
  try {
    const answer = await req<TakeAnswer>(`/api/records/${props.ticket.id}/take`, { method: 'POST' });
    const reaction = formatReaction(answer.reactionSeconds);
    if (answer.statusWarning) toast.warning(answer.statusWarning);
    else if (answer.alreadyTaken) toast.success(t('Обращение уже ваше'));
    else {
      const suffix = reaction ? t(' — время реакции {reaction}', { reaction }) : '';
      toast.success(t('Обращение ваше{suffix}', { suffix }));
    }
    emit('taken');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось взять обращение'));
    emit('taken'); // отказ «уже взял …» — карточку обновить, чтобы было видно кто
  } finally {
    taking.value = false;
  }
}

const marking = ref(false);
const SPAM_HELP = {
  effect: t('Обращение закроется, уведомления по нему погаснут. Письма этого отправителя больше не станут обращениями — останутся в ящике.'),
  scope: t('Отправитель — домен письма (promo.example), у бесплатной почты — только сам адрес.'),
  undo: t('Откройте обращение снова любым открытым статусом — отправитель снова будет заводить обращения.'),
};

async function markSpam(): Promise<void> {
  if (marking.value || !props.canTake) return;
  if (!(await confirmAction(t('Закрыть обращение как спам?'), SPAM_HELP))) return;
  marking.value = true;
  try {
    const answer = await req<{ sender: string | null }>(`/api/records/${props.ticket.id}/spam`, { method: 'POST' });
    toast.success(t('Закрыто как спам'), answer.sender
      ? { description: t('Письма {v0} больше не станут обращениями', { v0: answer.sender }) } : undefined);
    emit('spam');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось закрыть как спам'));
  } finally {
    marking.value = false;
  }
}
</script>

<template>
  <div
    v-if="state.kind === 'queue' || state.kind === 'mine'"
    class="mx-5 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm text-status-warning-fg"
    role="status"
  >
    <span v-if="state.kind === 'queue'" class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span
        v-if="supportLineLabel"
        class="inline-flex shrink-0 items-center rounded-md border border-current/25 px-1.5 py-0.5 text-xs font-medium"
        data-test="queue-bar-support-line"
      >{{ supportLineLabel }}</span>
      <span> {{ t('В очереди') }} <b>{{ state.waiting }}</b> {{ t('— обращение ещё никто не взял') }} <!-- Жучок №208: после просрочки видно, кто уже знает, что клиент ждёт. -->
        <span v-if="state.overdue" class="block text-xs"> {{ t('Срок ответа прошёл — линии сообщено') }} {{ formatDateTime(state.overdue.lineAt) }}<template v-if="state.overdue.escalatedAt">{{ t(', руководителям —') }} {{ formatDateTime(state.overdue.escalatedAt) }}</template><template v-else-if="state.overdue.escalateAt">{{ t('; если никто не возьмёт,') }} {{ formatDateTime(state.overdue.escalateAt) }} {{ t('сообщим руководителям') }}</template>
        </span>
      </span>
    </span>
    <span v-else class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span
        v-if="supportLineLabel"
        class="inline-flex shrink-0 items-center rounded-md border border-current/25 px-1.5 py-0.5 text-xs font-medium"
        data-test="queue-bar-support-line"
      >{{ supportLineLabel }}</span>
      <span>{{ t('Назначено вам') }} <b>{{ state.waiting }}</b> {{ t('назад') }}<template v-if="canTake"> {{ t('— возьмите в работу') }}</template></span>
    </span>
    <div v-if="canTake" class="flex items-center gap-2">
      <Button size="sm" :disabled="taking || marking" @click="take">
        <Hand class="size-4" />{{ taking ? t('Берём…') : t('Взять в работу') }}
      </Button>
      <Button size="sm" variant="outline" :disabled="taking || marking" :title="t('Реклама или рассылка: закрыть, и письма отправителя больше не станут обращениями')" @click="markSpam">
        <MailWarning class="size-4" />{{ marking ? t('Закрываем…') : t('Спам') }}
      </Button>
    </div>
  </div>
  <div v-else-if="state.kind === 'assigned'" class="mx-5 mt-3 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm text-muted-foreground" role="status">
    <span
      v-if="supportLineLabel"
      class="inline-flex shrink-0 items-center rounded-md border border-border bg-surface-card px-1.5 py-0.5 text-xs font-medium text-foreground"
      data-test="queue-bar-support-line"
    >{{ supportLineLabel }}</span>
    <span>{{ t('Назначено:') }} <span class="text-foreground">{{ state.names }}</span> {{ t('— ещё не взято в работу (') }}{{ state.waiting }})</span>
  </div>
  <div v-else-if="state.kind === 'taken'" class="mx-5 mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
    <span
      v-if="supportLineLabel"
      class="inline-flex shrink-0 items-center rounded-md border border-border bg-surface-card px-1.5 py-0.5 text-xs font-medium text-foreground"
      data-test="queue-bar-support-line"
    >{{ supportLineLabel }}</span>
    <span>{{ t('Взято в работу:') }} <span class="text-foreground">{{ state.mine ? t('вами') : state.who }}</span><template v-if="state.reaction">{{ t(', время реакции') }} {{ state.reaction }}</template></span>
  </div>
</template>
