<script setup lang="ts">
/**
 * «Деньги» справа в окне сделки, как в макете v4: сколько получено из плана,
 * график платежей по счетам 1С и сколько клиент должен по другим договорам.
 */
import { computed } from 'vue';
import { ONEC_LEGACY_INVOICE_YEAR, type WorkflowCaseDetail } from '@avateam/shared';
import { Button } from '@/components/ui/button';
import { dateLabel } from './format';
import { clientLines, dm, draftInvoices, dueText, invoiceLines, moneySummary, moneyText, type InvoiceLine } from './case-view';
import OnecContractsPanel from './OnecContractsPanel.vue';
import { t } from '@/i18n';

const props = defineProps<{ detail: WorkflowCaseDetail; today: string; timeZone: string }>();
const emit = defineEmits<{ edit: []; changed: [message: string]; 'open-record': [id: number] }>();

const lines = computed(() => invoiceLines(props.detail, props.today));
const sum = computed(() => moneySummary(props.detail, lines.value));
const currency = computed(() => props.detail.record.currency);
/** База полосы: план сделки, а если счетов выставлено больше — выставленное. */
const base = computed(() => Math.max(sum.value.plan ?? 0, sum.value.invoiced));
const part = (value: number) => base.value > 0 ? `${Math.max(0, Math.min(100, (value / base.value) * 100))}%` : '0%';
const synced = computed(() => props.detail.invoices.reduce<string | null>((max, inv) => !max || inv.syncedAt > max ? inv.syncedAt : max, null));
/**
 * Платежи счёта — по id счёта, а не по номеру. Было (L7, аудит 16.10.2026):
 * сравнение номеров строкой, а номера 1С повторяются по годам (706 повторов) —
 * платёж прошлогоднего «№ 12» показывался и под нынешним «№ 12».
 */
const paymentsOf = (line: InvoiceLine) => props.detail.payments.filter(pay => pay.invoiceId != null && pay.invoiceId === line.inv.id);
const STATE: Record<InvoiceLine['state'], [string, string]> = {
  written_off: [t('Списан в ERP'), 'off'], paid: [t('Оплачен'), 'ok'], partial: [t('Частично'), 'pri'], overdue: [t('Просрочен'), 'bad'], wait: [t('Ждём'), 'pri'], unknown: [t('Нет данных'), 'off'],
  closed: [t('Сверить с 1С'), 'off'],
};
/** Поступления сверх разнесённого по счетам (аванс, оплата без счёта) — считает сервер, как и «получено». */
const unallocated = computed(() => props.detail.record.unallocatedAmount);
/**
 * Долг по другим договорам — без «сверить с 1С» по закрытым договорам (жучки
 * №110, №144) и по счетам до 2023 года без договора ERP: их суммы отдельными строками.
 */
const clientSplit = computed(() => clientLines(props.detail, props.today));
const client = computed(() => clientSplit.value.open);
const clientTotal = (field: 'debt' | 'closed' | 'legacy') => clientSplit.value.amounts
  .filter(part => part[field] >= 0.5).map(part => moneyText(part[field], part.currency)).join(' · ');
/** Черновики в долг не входят, но молча не пропадают: иначе их выставили бы второй раз. */
const drafts = computed(() => draftInvoices(props.detail));
/** Счёт договора, связанного со сделкой, а не самой сделки: подписываем, чей он. */
const via = (line: InvoiceLine) => line.inv.caseId != null && line.inv.caseId !== props.detail.record.id
  ? props.detail.contracts.find(item => item.id === line.inv.caseId)?.title ?? t('договор #{v0}', { v0: line.inv.caseId }) : null;
</script>

<template>
  <div class="cm">
    <section class="cm-box">
      <template v-if="sum.currencies">
        <p v-if="sum.plan != null" class="muted">{{ t('План') }} {{ moneyText(sum.plan, currency) }}</p>
        <div v-for="group in sum.currencies" :key="group.currency">
          <div class="cm-big">
            <span>{{ t('Получено') }} <b>{{ moneyText(group.paid, group.currency) }}</b></span>
            <span class="muted">{{ t('из') }} {{ moneyText(group.invoiced, group.currency) }}</span>
          </div>
          <p v-if="group.waiting">{{ t('Ждём в срок') }} {{ moneyText(group.waiting, group.currency) }}</p>
          <p v-if="group.overdue" class="bad">{{ t('Просрочено') }} {{ moneyText(group.overdue, group.currency) }}</p>
          <p v-if="group.closed" class="muted">{{ t('Сверить с 1С') }} {{ moneyText(group.closed, group.currency) }}</p>
        </div>
        <p class="muted">{{ t('Валюты различаются или не указаны. Общую долю оплаты не рассчитываем.') }}</p>
      </template>
      <div v-else class="cm-big">
        <span>{{ t('Получено') }} <b>{{ moneyText(sum.paid, currency) }}</b></span>
        <span class="muted">{{ t('из') }} {{ sum.plan != null ? moneyText(sum.plan, currency) : sum.invoiced ? moneyText(sum.invoiced, currency) : '—' }}</span>
      </div>
      <p v-if="unallocated != null && unallocated >= 0.5" class="muted">{{ t('Ещё') }} {{ moneyText(unallocated, currency) }} {{ t('поступило по договору сверх оплаты счетов. В «Получено» эта сумма не входит.') }}</p>
      <p v-else-if="unallocated == null && detail.payments.length" class="muted">{{ t('Свободный аванс не определён. Сверьте привязку счетов и валюты платежей в 1С.') }}</p>
      <div v-if="!sum.currencies" class="cm-bar" aria-hidden="true"><i class="ok" :style="{ width: part(sum.paid) }" /><i class="bad" :style="{ width: part(sum.overdue) }" /><i class="pri" :style="{ width: part(sum.waiting) }" /><i class="off" :style="{ width: part(sum.closed) }" /></div>
      <p class="muted">
        <template v-if="!sum.currencies">{{ t('Зелёное оплачено') }}<template v-if="sum.overdue">{{ t(', красное просрочено') }}</template><template v-if="sum.waiting">{{ t(', синее ждём в срок') }}</template><template v-if="sum.closed">{{ t(', серое — договор не в работе, срок прошёл, а 1С оплату не видит: сверьте с 1С') }}</template>.</template>
        {{ synced ? t('Данные из 1С, сверка {v0}.', { v0: dateLabel(synced, timeZone) }) : t('Счетов из 1С по этой сделке пока нет.') }}
      </p>
    </section>

    <section>
      <h4 class="cm-h">{{ t('График платежей') }}</h4>
      <div v-for="line in lines" :key="line.inv.id" class="cm-row">
        <div>
          <b>{{ t('Счёт №') }} {{ line.inv.number || '—' }} · {{ moneyText(line.inv.amount, line.inv.currency) }}</b>
          <span class="muted">{{ t('от') }} {{ dm(line.inv.issuedAt) }}{{ line.inv.dueAt ? t(' · срок {v0}', { v0: dueText(line.inv) }) : '' }}{{ line.state === 'partial' || line.state === 'overdue' ? t(' · ждём {v0}', { v0: moneyText(line.rest, line.inv.currency) }) : '' }}</span>
          <span v-if="via(line)" class="muted">{{ t('по договору «') }}{{ via(line) }}»</span>
          <span v-for="pay in paymentsOf(line)" :key="pay.id" class="muted">{{ t('п/п') }} {{ pay.number || '—' }} {{ t('от') }} {{ dm(pay.paidAt) }} · {{ moneyText(pay.amount, pay.currency) }}</span>
        </div>
        <span v-if="(line.inv.writtenOffAmount ?? 0) > 0" class="muted">{{ t('списано в ERP') }} {{ moneyText(line.inv.writtenOffAmount, line.inv.currency) }}</span>
        <span class="cm-pill" :class="STATE[line.state][1]">{{ STATE[line.state][0] }}{{ line.state === 'overdue' ? t(' {v0} дн', { v0: line.late }) : '' }}</span>
      </div>
      <div v-if="sum.notInvoiced" class="cm-row">
        <div><b>{{ t('Не выставлено ·') }} {{ moneyText(sum.notInvoiced, currency) }}</b><span class="muted">{{ t('разница между суммой сделки и счетами 1С') }}</span></div>
        <span class="cm-pill off">{{ t('Позже') }}</span>
      </div>
      <p v-if="!lines.length" class="muted">{{ drafts.length ? t('Проведённых счетов по договору в 1С нет — только черновики ниже.') : t('Счетов по договору в 1С нет. Договор 1С связывается с карточкой по номеру и ИНН клиента или вручную — из «Договоров 1С» клиента здесь или из списка «Счета»; счёт появится после загрузки.') }}</p>
    </section>

    <section v-if="drafts.length">
      <h4 class="cm-h">{{ t('Черновики в 1С') }}</h4>
      <div v-for="inv in drafts" :key="inv.id" class="cm-mini">
        <span>{{ t('Счёт №') }} {{ inv.number || '—' }} <span class="muted">{{ t('от') }} {{ dm(inv.issuedAt) }}</span></span>
        <span class="muted">{{ moneyText(inv.amount, inv.currency) }}</span>
      </div>
      <p class="muted">{{ t('Не проведены в 1С: клиенту не выставлены, в долг и «ждём» не входят.') }}</p>
    </section>

    <section v-if="detail.workflow.paymentTerms">
      <h4 class="cm-h">{{ t('Условия оплаты') }}</h4>
      <p class="cm-terms">{{ detail.workflow.paymentTerms }}</p>
    </section>

    <section v-if="client.length">
      <h4 class="cm-h">{{ t('Клиент должен по другим договорам ·') }} {{ clientTotal('debt') || t('сумма не указана') }}</h4>
      <div v-for="line in client.slice(0, 8)" :key="line.inv.id" class="cm-mini">
        <Button
          v-if="line.inv.caseId != null"
          type="button"
          variant="link"
          size="xs"
          class="h-auto min-h-6 justify-start p-0 text-left text-xs font-normal"
          @click="emit('open-record', line.inv.caseId)"
        >{{ t('Счёт №') }} {{ line.inv.number || '—' }} <span class="muted">{{ t('от') }} {{ dm(line.inv.issuedAt) }}</span></Button>
        <span v-else>{{ t('Счёт №') }} {{ line.inv.number || '—' }} <span class="muted">{{ t('от') }} {{ dm(line.inv.issuedAt) }}</span></span>
        <b :class="{ bad: line.state === 'overdue' }">{{ moneyText(line.rest, line.inv.currency) }}</b>
      </div>
      <p v-if="client.length > 8" class="muted">{{ t('и ещё') }} {{ client.length - 8 }}</p>
    </section>
    <p v-if="clientTotal('closed')" class="muted">{{ t('По закрытым договорам клиента срок прошёл, а 1С оплату не видит:') }} {{ clientTotal('closed') }} {{ t('— в долг не входит, сверьте с 1С.') }}</p>
    <p v-if="clientTotal('legacy')" class="muted">{{ t('По счетам клиента до') }} {{ ONEC_LEGACY_INVOICE_YEAR }} {{ t('года без договора в ERP 1С оплату не видит:') }} {{ clientTotal('legacy') }} {{ t('— в долг не входит: такие счета оплачены или списаны, это знает 1С. Сверьте с 1С.') }}</p>

    <OnecContractsPanel :detail="detail" @changed="message => emit('changed', message)" />

    <div class="cm-btns"><Button v-if="detail.capabilities.canEdit" type="button" variant="outline" size="sm" @click="emit('edit')">{{ t('Изменить сумму и условия') }}</Button></div>
  </div>
</template>
