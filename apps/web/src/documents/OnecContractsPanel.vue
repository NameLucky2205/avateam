<script setup lang="ts">
/**
 * Договоры 1С в «Деньгах» окна сделки: какие привязаны к ней (или к связанным
 * с ней договорам) и как — вручную или по номеру и ИНН, — и свободные договоры
 * того же клиента, которые можно привязать отсюда. Ручное решение
 * синхронизация с 1С не затирает.
 */
import { computed, ref } from 'vue';
import type { WorkflowCaseDetail, WorkflowOnecContract } from '@avateam/shared';
import { Button } from '@/components/ui/button';
import { confirmAction } from '../lib/action-help';
import { workflowApi } from './api';
import { errorText } from './format';
import { moneyText } from './case-view';
import { onecContractName, onecLinkNote } from './onec-links';

type ContractPanelDetail = Pick<WorkflowCaseDetail, 'contracts' | 'onecContracts'> & {
  record: Pick<WorkflowCaseDetail['record'], 'id' | 'kind'>;
  capabilities: Pick<WorkflowCaseDetail['capabilities'], 'canEdit'>;
};
const props = defineProps<{ detail: ContractPanelDetail }>();
const emit = defineEmits<{ changed: [message: string] }>();

const busy = ref<number | null>(null);
const error = ref('');
const own = computed(() => props.detail.onecContracts.filter(item => item.caseId != null));
const free = computed(() => props.detail.onecContracts.filter(item => item.caseId == null));
const canEdit = computed(() => props.detail.capabilities.canEdit);
const kindWord = computed(() => props.detail.record.kind === 'deal' ? 'сделке' : 'договору');
const viaRelated = (item: WorkflowOnecContract) => item.caseId !== props.detail.record.id
  ? props.detail.contracts.find(contract => contract.id === item.caseId)?.title ?? `договор #${item.caseId}` : null;

function contractFigures(item: WorkflowOnecContract): string {
  const count = `Счетов в выгрузке 1С с учётом архива ERP — ${item.invoices}`;
  return item.amount == null ? count : `${count} · сумма договора ${moneyText(item.amount, item.currency)}`;
}

async function run(item: WorkflowOnecContract, action: () => Promise<unknown>, message: string): Promise<void> {
  if (busy.value != null) return;
  busy.value = item.id; error.value = '';
  try {
    await action();
    emit('changed', message);
  } catch (caught) { error.value = errorText(caught); }
  finally { busy.value = null; }
}
function link(item: WorkflowOnecContract): void {
  void run(item, () => workflowApi.onecLink(item.id, props.detail.record.id), `${onecContractName(item)} привязан к ${kindWord.value}`);
}
async function unlink(item: WorkflowOnecContract): Promise<void> {
  const ok = await confirmAction(`Отвязать ${onecContractName(item)}?`, {
    effect: 'Счета и оплаты этого договора 1С перестанут считаться в деньгах карточки; синхронизация не привяжет его снова.',
    scope: `Только этот договор 1С и его ${item.invoices} сч. Карточки ERP и данные в 1С не меняются.`,
    undo: 'Привяжите договор 1С снова — здесь или из списка «Счета».',
  });
  if (ok) void run(item, () => workflowApi.onecUnlink(item.id), `${onecContractName(item)} отвязан`);
}
</script>

<template>
  <section v-if="detail.onecContracts.length" class="cm-onec">
    <h4 class="cm-h">Договоры 1С</h4>
    <div v-for="item in own" :key="item.id" class="cm-row">
      <div>
        <b>{{ onecContractName(item) }}</b>
        <span class="muted">{{ onecLinkNote(item) }}{{ viaRelated(item) ? ` · через «${viaRelated(item)}»` : '' }}</span>
        <span class="muted">{{ contractFigures(item) }}</span>
      </div>
      <Button v-if="canEdit && !viaRelated(item)" type="button" variant="outline" size="sm" :disabled="busy != null" @click="unlink(item)">{{ busy === item.id ? 'Отвязываем…' : 'Отвязать' }}</Button>
    </div>
    <template v-if="free.length">
      <p class="muted">Договоры этого клиента в 1С, не привязанные ни к одной карточке ERP. Пока договор не привязан, его счета не входят в деньги ни одной сделки — они видны только в «Клиент должен по другим договорам» и у администратора в списке «Счета».</p>
      <div v-for="item in free" :key="item.id" class="cm-row">
        <div>
          <b>{{ onecContractName(item) }}</b>
          <span class="muted">{{ onecLinkNote(item) }} · {{ contractFigures(item) }}</span>
        </div>
        <Button v-if="canEdit" type="button" variant="outline" size="sm" :disabled="busy != null" @click="link(item)">{{ busy === item.id ? 'Привязываем…' : `Привязать к ${kindWord}` }}</Button>
      </div>
    </template>
    <p v-if="error" class="bad" role="alert">{{ error }}</p>
  </section>
</template>
