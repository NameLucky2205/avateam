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
import { t } from '@/i18n';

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
const kindWord = computed(() => props.detail.record.kind === 'deal' ? t('сделке') : t('договору'));
const viaRelated = (item: WorkflowOnecContract) => item.caseId !== props.detail.record.id
  ? props.detail.contracts.find(contract => contract.id === item.caseId)?.title ?? t('договор #{v0}', { v0: item.caseId }) : null;

function contractFigures(item: WorkflowOnecContract): string {
  const count = t('Счетов в выгрузке 1С с учётом архива ERP — {v0}', { v0: item.invoices });
  return item.amount == null ? count : t('{v0} · сумма договора {v1}', { v0: count, v1: moneyText(item.amount, item.currency) });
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
  void run(item, () => workflowApi.onecLink(item.id, props.detail.record.id), t('{v0} привязан к {v1}', { v0: onecContractName(item), v1: kindWord.value }));
}
async function unlink(item: WorkflowOnecContract): Promise<void> {
  const ok = await confirmAction(t('Отвязать {v0}?', { v0: onecContractName(item) }), {
    effect: t('Счета и оплаты этого договора 1С перестанут считаться в деньгах карточки; синхронизация не привяжет его снова.'),
    scope: t('Только этот договор 1С и его {v0} сч. Карточки ERP и данные в 1С не меняются.', { v0: item.invoices }),
    undo: t('Привяжите договор 1С снова — здесь или из списка «Счета».'),
  });
  if (ok) void run(item, () => workflowApi.onecUnlink(item.id), t('{v0} отвязан', { v0: onecContractName(item) }));
}
</script>

<template>
  <section v-if="detail.onecContracts.length" class="cm-onec">
    <h4 class="cm-h">{{ t('Договоры 1С') }}</h4>
    <div v-for="item in own" :key="item.id" class="cm-row">
      <div>
        <b>{{ onecContractName(item) }}</b>
        <span class="muted">{{ onecLinkNote(item) }}{{ viaRelated(item) ? t(' · через «{v0}»', { v0: viaRelated(item) }) : '' }}</span>
        <span class="muted">{{ contractFigures(item) }}</span>
      </div>
      <Button v-if="canEdit && !viaRelated(item)" type="button" variant="outline" size="sm" :disabled="busy != null" @click="unlink(item)">{{ busy === item.id ? t('Отвязываем…') : t('Отвязать') }}</Button>
    </div>
    <template v-if="free.length">
      <p class="muted">{{ t('Договоры этого клиента в 1С, не привязанные ни к одной карточке ERP. Пока договор не привязан, его счета не входят в деньги ни одной сделки — они видны только в «Клиент должен по другим договорам» и у администратора в списке «Счета».') }}</p>
      <div v-for="item in free" :key="item.id" class="cm-row">
        <div>
          <b>{{ onecContractName(item) }}</b>
          <span class="muted">{{ onecLinkNote(item) }} · {{ contractFigures(item) }}</span>
        </div>
        <Button v-if="canEdit" type="button" variant="outline" size="sm" :disabled="busy != null" @click="link(item)">{{ busy === item.id ? t('Привязываем…') : t('Привязать к {v0}', { v0: kindWord }) }}</Button>
      </div>
    </template>
    <p v-if="error" class="bad" role="alert">{{ error }}</p>
  </section>
</template>
