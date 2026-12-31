<script setup lang="ts">
/**
 * Договор 1С счёта из списка «Счета»: привязать к сделке или договору того же
 * клиента, отвязать или завести по нему договор ERP. Ручное решение
 * синхронизация с 1С не затирает; счета договора идут за ним сразу.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import type { WorkflowHomeInvoice } from '@avateam/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import ActionHelp from '@/components/ActionHelp.vue';
import { confirmAction } from '../lib/action-help';
import { workflowApi, type WorkflowLinkTarget } from './api';
import { errorText } from './format';
import { onecContractName, onecLinkNote } from './onec-links';
import { t } from '@/i18n';

const props = defineProps<{ open: boolean; invoice: WorkflowHomeInvoice | null; partyTitle: string | null; scope: 'mine' | 'all' }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; done: [message: string] }>();

const busy = ref(false);
const error = ref('');
const targetId = ref<number | null>(null);
const choices = ref<WorkflowLinkTarget[]>([]);
const search = ref('');
const loading = ref(false);
const nextOffset = ref<number | null>(null);
const total = ref(0);
let controller: AbortController | undefined;
let generation = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const contract = computed(() => props.invoice?.onecContract ?? null);
const name = computed(() => contract.value ? onecContractName(contract.value) : '');
const targets = computed(() => choices.value.map(item => ({ id: item.id,
  label: `${item.kind === 'deal' ? t('Сделка') : t('Договор')} #${item.id} · ${item.title}` })));
const CREATE_HELP = {
  effect: t('Заведём карточку договора с номером, датой и суммой из 1С; клиент — по ИНН, если он в ERP один. Договор 1С сразу привяжется к ней вручную.'),
  scope: t('Одна новая карточка договора; счета и оплаты этого договора 1С начнут считаться в ней.'),
  undo: t('Отвяжите договор 1С и удалите карточку — она полежит в Корзине 30 дней.'),
};

watch(() => [props.open, props.invoice?.id, props.scope], () => {
  error.value = '';
  choices.value = []; total.value = 0; nextOffset.value = null; targetId.value = null;
  search.value = '';
  schedule(0);
}, { immediate: true });
watch(search, () => schedule(200));

function schedule(delay: number): void {
  clearTimeout(timer);
  controller?.abort(); generation++;
  if (!props.open || props.invoice?.partyId == null || props.invoice.caseId != null) { loading.value = false; return; }
  loading.value = true;
  timer = setTimeout(() => { void loadTargets(false); }, delay);
}
async function loadTargets(append: boolean): Promise<void> {
  const partyId = props.invoice?.partyId;
  if (!props.open || partyId == null || (append && (nextOffset.value == null || loading.value))) return;
  const version = ++generation;
  controller?.abort();
  const request = new AbortController(); controller = request;
  loading.value = true; error.value = '';
  if (!append) { choices.value = []; targetId.value = null; }
  try {
    const result = await workflowApi.linkTargets({ scope: props.scope, partyId, search: search.value, offset: append ? nextOffset.value! : 0, limit: 50 }, request.signal);
    if (version !== generation || request.signal.aborted) return;
    choices.value = append ? [...choices.value, ...result.rows.filter(item => !choices.value.some(old => old.id === item.id))] : result.rows;
    total.value = result.total; nextOffset.value = result.nextOffset;
    targetId.value ??= choices.value[0]?.id ?? null;
  } catch (caught) {
    if (version === generation && !request.signal.aborted) error.value = errorText(caught);
  } finally { if (version === generation) loading.value = false; }
}
onBeforeUnmount(() => { clearTimeout(timer); generation++; controller?.abort(); });

async function run(action: () => Promise<unknown>, message: string): Promise<void> {
  if (busy.value || !contract.value) return;
  busy.value = true; error.value = '';
  try {
    await action();
    emit('done', message);
    emit('update:open', false);
  } catch (caught) { error.value = errorText(caught); }
  finally { busy.value = false; }
}
function link(): void {
  const c = contract.value, target = targetId.value;
  if (c && target != null) void run(() => workflowApi.onecLink(c.id, target), t('{v0} привязан к карточке #{v1}', { v0: name.value, v1: target }));
}
async function unlink(): Promise<void> {
  const c = contract.value;
  if (!c || !(await confirmAction(t('Отвязать {v0}?', { v0: name.value }), {
    effect: t('Счета и оплаты этого договора 1С перестанут считаться в деньгах карточки; синхронизация не привяжет его снова.'),
    scope: t('Только этот договор 1С. Карточки ERP и данные в 1С не меняются.'),
    undo: t('Привяжите договор 1С снова — здесь или в окне сделки.'),
  }))) return;
  void run(() => workflowApi.onecUnlink(c.id), t('{v0} отвязан', { v0: name.value }));
}
function create(): void {
  const c = contract.value;
  if (c) void run(() => workflowApi.onecCreateContract(c.id), t('По «{v0}» заведён договор ERP', { v0: name.value }));
}
</script>

<template>
  <Dialog :open="open" @update:open="value => { if (!busy) emit('update:open', value) }">
    <DialogContent class="dw-onec-link-dialog sm:max-w-lg">
      <DialogHeader class="min-w-0 break-words">
        <DialogTitle>{{ name || t('Договор 1С') }}</DialogTitle>
        <DialogDescription>{{ partyTitle ?? t('Клиента нет в ERP') }}<template v-if="invoice"> {{ t('· счёт №') }} {{ invoice.number || '—' }}</template><template v-if="contract"> · {{ onecLinkNote({ link: contract.link, linkedBy: null, linkedAt: null }) }}</template></DialogDescription>
      </DialogHeader>
      <div v-if="!contract" class="dw-muted">{{ t('У счёта в 1С не указан договор: привязывать нечего. Укажите договор в счёте в 1С — после загрузки он появится здесь.') }}</div>
      <div v-else class="dw-form dw-link-form">
        <template v-if="invoice?.caseId != null">
          <p class="dw-muted">{{ t('Привязан к карточке #') }}{{ invoice.caseId }}{{ t('. Его счета и оплаты считаются в ней.') }}</p>
          <div class="dw-dialog-footer dw-link-actions"><Button type="button" variant="outline" :disabled="busy" @click="unlink">{{ t('Отвязать') }}</Button></div>
        </template>
        <template v-else>
          <label v-if="invoice?.partyId != null">{{ t('Найти сделку или договор клиента') }}<input v-model="search" class="dw-input" :disabled="busy" maxlength="200" :placeholder="t('Название или номер карточки')"></label>
          <p v-if="loading" class="dw-muted" role="status">{{ t('Загружаем карточки клиента…') }}</p>
          <div v-if="targets.length" class="flex min-w-0 flex-col gap-1 text-xs font-medium">
            <span>{{ t('Привязать к сделке или договору этого клиента') }}</span>
            <Select
              :model-value="targetId != null ? String(targetId) : undefined"
              :disabled="busy"
              @update:model-value="(v) => { if (v != null) targetId = Number(v); }"
            >
              <SelectTrigger :aria-label="t('Привязать к сделке или договору этого клиента')">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem v-for="item in targets" :key="item.id" :value="String(item.id)">{{ item.label }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button v-if="nextOffset != null" type="button" variant="outline" size="sm" :disabled="busy || loading" @click="loadTargets(true)">{{ t('Показать ещё · загружено') }} {{ choices.length }} {{ t('из') }} {{ total }}</Button>
          <p v-if="!targets.length && !loading && !error" class="dw-muted">{{ invoice?.partyId == null ? t('Клиента нет в ERP или у его ИНН несколько карточек. Заведите клиента («Завести клиентов из 1С») или уберите дубль — тогда договор можно будет привязать.') : search ? t('По запросу ничего не найдено. Измените поиск.') : t('У клиента нет сделок и договоров в ERP — заведите договор из 1С.') }}</p>
          <Button v-if="error && !targets.length && invoice?.partyId != null" type="button" variant="outline" size="sm" :disabled="loading || busy" @click="loadTargets(false)">{{ t('Повторить загрузку') }}</Button>
          <div class="dw-dialog-footer dw-link-actions">
            <Button type="button" variant="outline" :disabled="busy || loading || targetId == null" @click="link">{{ busy ? t('Сохраняем…') : t('Привязать') }}</Button>
            <Button type="button" :disabled="busy" @click="create">{{ t('Создать договор ERP из договора 1С') }}</Button>
          </div>
          <ActionHelp v-bind="CREATE_HELP" />
        </template>
        <p v-if="error" class="dw-error" role="alert">{{ error }}</p>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.dw-link-form,
.dw-link-form label { min-width: 0; }
.dw-link-actions { flex-wrap: wrap; }
.dw-link-actions :deep(button) {
  min-width: 0;
  max-width: 100%;
  min-height: 2.25rem;
  height: auto;
  white-space: normal;
  overflow-wrap: anywhere;
}
</style>
