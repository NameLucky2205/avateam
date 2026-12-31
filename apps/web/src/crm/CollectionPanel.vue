<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { req } from '../http';
import { api } from '../api';
import { currentUser } from '../auth';
import { canBeAssigned } from '../lib/people';
import { confirmAction } from '@/lib/action-help';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { t, intlLocale } from '@/i18n';
interface Invoice { id: number; canCollect: boolean; number: string; remaining: number | null; currency: string | null; age: number | null; collection: { stage: string; revision: number; taskId: number | null; reason: string | null; writtenOffAmount: number }; }
interface Collection { title: string; today: string; recipient: string; invoices: Invoice[]; canEdit?: boolean; mayWriteOff: boolean; }
const props = defineProps<{ recordId: number; mayEdit: boolean; defaultOpen?: boolean }>();
const emit = defineEmits<{ changed: []; 'open-record': [id: number] }>();
const opened = ref(Boolean(props.defaultOpen)); const loading = ref(false); const busy = ref(false); const error = ref(''); const data = ref<Collection | null>(null);
const canEdit = computed(() => data.value?.canEdit ?? props.mayEdit);
const assigneeId = ref(currentUser.value?.id ?? 0); const dueAt = ref(''); const reason = ref('');
const users = ref<Array<{ id: number; name: string }>>([]); const recipient = ref('');
interface Letter { subject: string; text: string }
const letter = ref<(Letter & { source: Invoice; contact: string }) | null>(null); const draftMessage = ref('');
const stages: Record<string, string> = { none: t('Не начато'), reminder: t('Напоминание'), claim: t('Претензия'), court: t('Подготовка к суду'), written_off: t('Списано в ERP') };
const next: Record<string, string> = { none: 'reminder', reminder: 'claim', claim: 'court' };
const money = (amount: number | null, currency: string | null) => amount == null ? '—' : `${amount.toLocaleString(intlLocale(), { maximumFractionDigits: 2 })} ${currency ?? ''}`;
let generation = 0;
const readCollection = () => req<Collection>(`/api/crm/cases/${props.recordId}/collections`);
function updateCollection(fresh: Collection) {
  data.value = fresh;
  const draft = letter.value;
  if (!draft) { recipient.value = fresh.recipient; return; }
  const old = draft.source;
  const current = fresh.invoices.find(invoice => invoice.id === old.id);
  if (!current?.canCollect || current.collection.revision !== old.collection.revision
    || current.collection.stage !== old.collection.stage || current.remaining !== old.remaining
    || current.currency !== old.currency || current.number !== old.number || fresh.recipient !== draft.contact) {
    letter.value = null;
    recipient.value = fresh.recipient;
    error.value = t('Счёт, этап взыскания или получатель изменились. Старое письмо не сохранено.');
  }
}
async function load() {
  const request = ++generation;
  loading.value = true; error.value = '';
  try {
    const fresh = await readCollection();
    if (request !== generation) return;
    updateCollection(fresh);
    if (!dueAt.value) { const date = new Date(`${fresh.today}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + 7); dueAt.value = date.toISOString().slice(0, 10); }
    try {
      const options = (await api.users()).filter(canBeAssigned);
      if (request === generation) users.value = options;
    } catch { if (request === generation) users.value = currentUser.value ? [{ id: currentUser.value.id, name: currentUser.value.name }] : []; }
  } catch (e) { if (request === generation) error.value = e instanceof Error ? e.message : t('Не удалось загрузить взыскание'); }
  finally { if (request === generation) loading.value = false; }
}
async function toggle() { opened.value = !opened.value; if (opened.value) await load(); }
watch(() => props.recordId, () => {
  generation++;
  opened.value = Boolean(props.defaultOpen); loading.value = false; busy.value = false;
  data.value = null; letter.value = null; reason.value = ''; dueAt.value = ''; recipient.value = '';
  error.value = ''; draftMessage.value = ''; assigneeId.value = currentUser.value?.id ?? 0;
  if (props.defaultOpen) void load();
}, { immediate: true });
async function advance(invoice: Invoice, action: string) {
  if (busy.value || loading.value || !canEdit.value) return;
  const request = generation;
  const writeoff = action === 'writeoff' || action === 'restore';
  if (writeoff && !(await confirmAction(action === 'restore' ? t('Отменить списание?') : t('Списать остаток долга в ERP?'), {
    effect: action === 'restore' ? t('Остаток снова будет учитываться в задолженности ERP.') : t('Остаток {v0} исключится из задолженности ERP.', { v0: money(invoice.remaining, invoice.currency) }),
    scope: t('Только счёт № {v0}. Данные, оплаты и проводки 1С не изменятся. Основание сохранится в ленте.', { v0: invoice.number }),
    undo: action === 'restore' ? t('Повторно оформить списание с основанием.') : t('Администратор может нажать «Отменить списание» в этой панели.'),
  }, { destructive: action === 'writeoff', confirmLabel: action === 'restore' ? t('Отменить списание') : t('Списать') }))) return;
  if (request !== generation || busy.value || !canEdit.value) return;
  busy.value = true; error.value = ''; draftMessage.value = '';
  try {
    const response = await req<Collection & { letter: Letter | null }>(`/api/crm/cases/${props.recordId}/collections/${invoice.id}`, {
      method: 'POST', body: JSON.stringify({ action, revision: invoice.collection.revision, reason: reason.value.trim(), ...(!writeoff ? { assigneeId: assigneeId.value, dueAt: dueAt.value } : {}) }),
    });
    if (request !== generation) return;
    const source = response.invoices.find(item => item.id === invoice.id);
    letter.value = !writeoff && response.letter && source?.canCollect
      ? { ...response.letter, source, contact: response.recipient } : null;
    recipient.value = response.recipient;
    data.value = response;
    emit('changed');
  } catch (e) { if (request === generation) error.value = e instanceof Error ? e.message : t('Не удалось изменить этап взыскания'); }
  finally { if (request === generation) busy.value = false; }
}
async function saveDraft() {
  if (!letter.value || busy.value || loading.value || !canEdit.value) return;
  const request = generation;
  busy.value = true; error.value = ''; draftMessage.value = '';
  try {
    const fresh = await readCollection();
    if (request !== generation) return;
    updateCollection(fresh);
    if (!canEdit.value || !letter.value) return;
    await api.mail.saveDraft({ to: recipient.value.trim(), subject: letter.value.subject, text: letter.value.text, recordId: props.recordId });
    if (request !== generation) return;
    draftMessage.value = t('Письмо сохранено в разделе «Почта → Черновики». Проверьте реквизиты и условия перед отправкой.');
    letter.value = null;
  } catch (e) { if (request === generation) error.value = e instanceof Error ? e.message : t('Не удалось сохранить черновик письма'); }
  finally { if (request === generation) busy.value = false; }
}
</script>
<template>
  <section class="my-3 space-y-3 rounded-lg border border-border p-3">
    <Button type="button" variant="outline" size="sm" :disabled="busy" @click="toggle">{{ opened ? t('Скрыть взыскание') : t('Взыскание и списание долга') }}</Button>
    <template v-if="opened">
      <p v-if="loading" role="status" class="text-xs">{{ t('Загружаем счета и этапы…') }}</p>
      <p v-if="error" role="alert" class="text-xs text-destructive">{{ error }}</p>
      <p class="text-xs text-muted-foreground">{{ t('Напоминание → претензия → подготовка к суду. Каждый шаг создаёт задачу с исполнителем и сроком. Письмо сохраняется отдельным действием в черновики.') }}</p>
      <div v-if="canEdit" class="grid gap-2 sm:grid-cols-2">
        <div class="flex flex-col gap-1 text-xs">
          <span>{{ t('Исполнитель') }}</span>
          <Select
            :model-value="assigneeId ? String(assigneeId) : undefined"
            @update:model-value="assigneeId = Number($event)"
          >
            <SelectTrigger class="h-9 w-full" :aria-label="t('Исполнитель')">
              <SelectValue :placeholder="t('Выберите исполнителя')" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="user in users" :key="user.id" :value="String(user.id)">{{ user.name }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <label class="text-xs">{{ t('Срок задачи') }}<Input v-model="dueAt" type="date" /></label>
        <label class="text-xs sm:col-span-2">{{ t('Комментарий / основание списания') }}<Input v-model="reason" maxlength="4000" :placeholder="t('Для списания и отмены укажите основание')" /></label>
      </div>
      <p v-if="data && !data.invoices.length" class="text-xs text-muted-foreground">{{ t('Нет выставленных счетов по этой карточке.') }}</p>
      <div v-for="invoice in data?.invoices ?? []" :key="invoice.id" class="space-y-2 border-t border-border pt-2 text-xs">
        <p class="font-medium">{{ t('Счёт №') }} {{ invoice.number }} {{ t('· остаток') }} {{ money(invoice.remaining, invoice.currency) }}<span v-if="invoice.age != null && invoice.age > 0"> {{ t('· просрочка') }} {{ invoice.age }} {{ t('дн.') }}</span></p>
        <p>{{ stages[invoice.collection.stage] }}<span v-if="invoice.collection.writtenOffAmount"> {{ t('· списано') }} {{ money(invoice.collection.writtenOffAmount, invoice.currency) }}</span></p>
        <Button v-if="invoice.collection.taskId" type="button" variant="link" size="xs" class="h-auto min-h-6 justify-start border-0 p-0 text-xs font-normal underline" @click="emit('open-record', invoice.collection.taskId)">{{ t('Открыть задачу #') }}{{ invoice.collection.taskId }}</Button>
        <div v-if="canEdit" class="flex flex-wrap gap-2">
          <Button v-if="next[invoice.collection.stage] && invoice.canCollect" type="button" size="sm" variant="outline" :disabled="busy || loading" @click="advance(invoice, next[invoice.collection.stage]!)">{{ stages[next[invoice.collection.stage]!] }}</Button>
          <Button v-if="data?.mayWriteOff && invoice.collection.stage !== 'written_off' && invoice.canCollect" type="button" size="sm" variant="destructive-soft" :disabled="busy || loading" @click="advance(invoice, 'writeoff')">{{ t('Списать остаток в ERP') }}</Button>
          <Button v-if="data?.mayWriteOff && invoice.collection.stage === 'written_off'" type="button" size="sm" variant="outline" :disabled="busy || loading" @click="advance(invoice, 'restore')">{{ t('Отменить списание') }}</Button>
        </div>
      </div>
      <div v-if="letter && canEdit" class="space-y-2 rounded border border-border p-3">
        <label class="block text-xs">{{ t('Кому') }}<Input v-model="recipient" type="email" :placeholder="t('Email клиента')" /></label>
        <label class="block text-xs">{{ t('Тема') }}<Input v-model="letter.subject" /></label>
        <label class="block text-xs">{{ t('Текст') }}<textarea v-model="letter.text" class="mt-1 min-h-40 w-full rounded border border-input bg-background p-2 text-sm"></textarea></label>
        <Button type="button" variant="default" size="sm" :disabled="busy || loading || !recipient.trim()" @click="saveDraft">{{ t('Сохранить черновик письма') }}</Button>
      </div>
      <p v-if="draftMessage" role="status" class="text-xs text-muted-foreground">{{ draftMessage }}</p>
    </template>
  </section>
</template>
