<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { closeDebtWarning, type WorkflowCaseDetail } from '@avateam/shared';
import { CLOSE_WITH_DEBT_HELP, confirmAction } from '@/lib/action-help';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { api } from '../api';
import { workflowApi } from './api';
import { errorText } from './format';
import { initialAmount, normalizeAmount } from './editor-terms';

const props = defineProps<{ open: boolean; detail: WorkflowCaseDetail }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; saved: [detail: WorkflowCaseDetail] }>();
const amount = ref<string | number | null>('');
const currency = ref('RUB');
const plannedDueAt = ref('');
const actualCompletedAt = ref('');
const notes = ref('');
const paymentTerms = ref('');
const contactId = ref('');
const stage = ref('');
const stageComment = ref('');
const nextAction = ref('');
const lossReason = ref('');
const initialNextAction = ref('');
const initialLossReason = ref('');
const busy = ref(false);
const error = ref('');
const isDeal = computed(() => props.detail.record.kind === 'deal');
const selectedStageMeta = computed(() => props.detail.stages.find(item => item.key === stage.value) ?? null);
const isLostStage = computed(() => isDeal.value && stage.value === 'lost');
const isActiveDealStage = computed(() => isDeal.value && stage.value !== 'lost' && stage.value !== 'won' && selectedStageMeta.value?.active !== false);
/*
 * Сумма из карточки, если у дела своей нет (GitLab #123): «Стоимость» была
 * пустой при договоре на 12 000 ₽ — шапка дела и карточка показывали сумму,
 * а окно условий нет. Подставленная сумма уходит на сервер, только если её
 * поправили: иначе сохранение записало бы в условия чужое число как правку.
 */
const amountShown = ref('');
const amountFromCard = ref(false);
const normalizedAmount = computed(() => normalizeAmount(amount.value, amountFromCard.value ? Number(amountShown.value) : undefined));
watch(() => props.open, open => {
  if (!open) return;
  const terms = props.detail.workflow;
  const shown = initialAmount(terms.amount, props.detail.record.amount);
  amount.value = terms.amount ?? props.detail.record.amount ?? '';
  amountShown.value = shown.text; amountFromCard.value = shown.fromCard;
  currency.value = terms.currency;
  plannedDueAt.value = terms.plannedDueAt?.slice(0, 10) ?? '';
  actualCompletedAt.value = terms.actualCompletedAt?.slice(0, 10) ?? '';
  notes.value = terms.notes;
  paymentTerms.value = terms.paymentTerms;
  contactId.value = terms.contactId == null ? '' : String(terms.contactId);
  stage.value = props.detail.record.stage ?? '';
  stageComment.value = '';
  nextAction.value = '';
  lossReason.value = '';
  initialNextAction.value = '';
  initialLossReason.value = '';
  error.value = '';
  if (props.detail.record.kind === 'deal') {
    const id = props.detail.record.id;
    void api.record(id).then(rec => {
      if (!props.open || props.detail.record.id !== id) return;
      const data = (rec.data ?? {}) as Record<string, unknown>;
      const na = typeof data.next_action === 'string' ? data.next_action.trim() : '';
      const lr = typeof data.loss_reason === 'string' ? data.loss_reason.trim() : '';
      initialNextAction.value = na;
      initialLossReason.value = lr;
      if (!nextAction.value) nextAction.value = na;
      if (!lossReason.value) lossReason.value = lr;
    }).catch(() => { /* поля остаются редактируемыми вручную */ });
  }
});
async function save(): Promise<void> {
  if (busy.value) return;
  if (normalizedAmount.value.error) { error.value = normalizedAmount.value.error; return; }
  const stageChanging = Boolean(stage.value && stage.value !== props.detail.record.stage);
  const trimmedNextAction = nextAction.value.trim();
  const trimmedLossReason = lossReason.value.trim();
  if (isDeal.value && stageChanging) {
    if (isLostStage.value && !trimmedLossReason) {
      error.value = 'Укажите причину проигрыша сделки в поле «Причина проигрыша»';
      return;
    }
    if (isActiveDealStage.value && !trimmedNextAction) {
      error.value = 'Укажите следующее действие по сделке';
      return;
    }
  }
  const parsedAmount = normalizedAmount.value.amount;
  const closing = stageChanging && selectedStageMeta.value?.active === false;
  const debt = closing ? closeDebtWarning(props.detail.record) : null;
  if (debt && !(await confirmAction(debt, CLOSE_WITH_DEBT_HELP))) return;
  busy.value = true; error.value = '';
  try {
    if (isDeal.value) {
      const dealData: Record<string, string> = {};
      if (trimmedNextAction && (trimmedNextAction !== initialNextAction.value || (stageChanging && isActiveDealStage.value))) {
        dealData.next_action = trimmedNextAction;
      }
      if (trimmedLossReason && (trimmedLossReason !== initialLossReason.value || (stageChanging && isLostStage.value))) {
        dealData.loss_reason = trimmedLossReason;
      }
      if (Object.keys(dealData).length) {
        await api.updateRecord(props.detail.record.id, { data: dealData });
        if ('next_action' in dealData) initialNextAction.value = dealData.next_action!;
        if ('loss_reason' in dealData) initialLossReason.value = dealData.loss_reason!;
      }
    }
    const result = await workflowApi.update(props.detail.record.id, {
      revision: props.detail.workflow.revision,
      amount: parsedAmount, currency: currency.value,
      plannedDueAt: plannedDueAt.value || null,
      actualCompletedAt: actualCompletedAt.value || null,
      contactId: contactId.value ? Number(contactId.value) : null,
      paymentTerms: paymentTerms.value, notes: notes.value,
      ...(stageChanging ? { stage: stage.value, stageComment: stageComment.value } : {}),
    });
    emit('saved', result); emit('update:open', false);
  } catch (caught) { error.value = errorText(caught); }
  finally { busy.value = false; }
}
</script>

<template>
  <Dialog :open="open" @update:open="value => { if (!busy) emit('update:open', value) }">
    <DialogContent class="max-h-[90vh] overflow-auto sm:max-w-xl">
      <DialogHeader><DialogTitle>Условия и исполнение</DialogTitle></DialogHeader>
      <p class="dw-muted">{{ detail.record.title }}</p>
      <form class="dw-form" @submit.prevent="save">
        <div class="dw-form-grid">
          <label>Стоимость<input v-model="amount" class="dw-input" type="text" inputmode="decimal" placeholder="Не указана">
            <span v-if="normalizedAmount.fromCard" class="dw-muted">из карточки договора</span></label>
          <label>Валюта<select v-model="currency" class="dw-select"><option>RUB</option><option>USD</option><option>EUR</option><option>CNY</option></select></label>
          <label>Плановый срок<input v-model="plannedDueAt" type="date" class="dw-input"></label>
          <label>Фактическое выполнение<input v-model="actualCompletedAt" type="date" class="dw-input"></label>
        </div>
        <!-- «Без этапа» выбрать было можно, а сохранить нельзя: этап молча оставался
             прежним (GitLab #125). Снять этап нельзя — пункт есть, только пока этапа нет. -->
        <label>Этап<select v-model="stage" class="dw-select"><option v-if="!detail.record.stage" value="" disabled>Без этапа — выберите этап</option><option v-for="item in detail.stages" :key="item.key" :value="item.key">{{ item.name }}</option></select></label>
        <label v-if="isDeal">Следующее действие<input v-model="nextAction" class="dw-input" :required="stage !== detail.record.stage && isActiveDealStage" maxlength="500" placeholder="Например: позвонить клиенту, отправить КП"></label>
        <label v-if="isLostStage">Причина проигрыша<input v-model="lossReason" class="dw-input" required maxlength="500" placeholder="Почему сделка не состоялась"></label>
        <label v-if="stage && stage !== detail.record.stage">Комментарий к переходу<textarea v-model="stageComment" class="dw-input" placeholder="Почему меняется этап"></textarea></label>
        <label>Контактное лицо<select v-model="contactId" class="dw-select"><option value="">Не выбрано</option><option v-for="person in detail.contacts" :key="person.id" :value="String(person.id)">{{ person.title }}</option></select></label>
        <label>Условия оплаты<textarea v-model="paymentTerms" class="dw-input" placeholder="Аванс, сроки оплаты, основания для выставления счетов"></textarea></label>
        <label>Заметки и аналитика<textarea v-model="notes" class="dw-input" placeholder="Договорённости, особенности клиента, следующие действия"></textarea></label>
        <p class="dw-muted">Оплаты и подписание подтверждаются источниками. Изменение этапа не подтверждает поступление денег или подпись клиента.</p>
        <p v-if="error" class="dw-error" role="alert">{{ error }}</p>
        <div class="dw-dialog-footer"><Button type="button" variant="outline" :disabled="busy" @click="emit('update:open', false)">Отмена</Button><Button type="submit" :disabled="busy">{{ busy ? 'Сохраняем…' : 'Сохранить' }}</Button></div>
      </form>
    </DialogContent>
  </Dialog>
</template>
