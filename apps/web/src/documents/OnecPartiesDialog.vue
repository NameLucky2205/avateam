<script setup lang="ts">
/**
 * «Завести клиентов из 1С»: ИНН из договоров и счетов 1С за выбранный период,
 * которых нет в справочнике контрагентов ERP. Сначала список, затем заведение
 * по явному подтверждению; повторный запуск ничего не дублирует, дубли ИНН не
 * трогает. Только администратору.
 */
import { computed, ref, watch } from 'vue';
import type { OnecPartiesPreview, OnecPartyCandidate } from '@avateam/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import ActionHelp from '@/components/ActionHelp.vue';
import { workflowApi } from './api';
import { errorText } from './format';
import { compactMoney, shortDate } from './home-view';
import { t, tp } from '@/i18n';

interface OnecPartyCurrencyAmount {
  currency: string | null;
  amount: number;
}
interface OnecPartyCandidateView extends OnecPartyCandidate {
  invoicedByCurrency?: OnecPartyCurrencyAmount[];
}
interface OnecPartiesPreviewView extends OnecPartiesPreview {
  create: OnecPartyCandidateView[];
}

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ 'update:open': [value: boolean]; done: [message: string] }>();

const MONTHS: Array<[number, string]> = [[3, t('3 месяца')], [6, t('полгода')], [12, t('год')], [24, t('2 года')]];
const months = ref(12);
const preview = ref<OnecPartiesPreviewView | null>(null);
const loading = ref(false);
const applying = ref(false);
const error = ref('');
const count = computed(() => preview.value?.create.length ?? 0);

function invoicedLabel(item: OnecPartyCandidateView): string {
  if (item.invoicedByCurrency?.length) {
    return item.invoicedByCurrency
      .map(part => compactMoney(part.amount, part.currency ?? 'без валюты')) /* i18n-ignore */
      .join(' · ');
  }
  return item.invoiced != null ? compactMoney(item.invoiced, 'RUB') : '—';
}
const help = computed(() => ({
  effect: t('Заведём {v0} контрагентов с названием, ИНН и КПП из 1С и сразу сопоставим с ними договоры и счета 1С.', { v0: `${count.value} ${tp(count.value, ['карточку', 'карточки', 'карточек'], ['card', 'cards'])}` }),
  scope: t('Только ИНН из списка ниже. Существующие карточки и дубли ИНН не меняются.'),
  undo: t('Удалите лишние карточки в справочнике контрагентов — они полежат в Корзине 30 дней.'),
}));

async function load(): Promise<void> {
  loading.value = true; error.value = '';
  try { preview.value = await workflowApi.onecParties(months.value); }
  catch (caught) { error.value = errorText(caught); preview.value = null; }
  finally { loading.value = false; }
}
async function apply(): Promise<void> {
  const list = preview.value?.create.map(item => item.inn) ?? [];
  if (!list.length || applying.value) return;
  applying.value = true; error.value = '';
  try {
    const result = await workflowApi.onecApplyParties(months.value, list);
    preview.value = result.preview;
    emit('done', result.created ? t('Заведено клиентов из 1С: {v0}', { v0: result.created }) : t('Новых клиентов не появилось: карточки уже есть'));
  } catch (caught) { error.value = errorText(caught); }
  finally { applying.value = false; }
}
watch(() => props.open, open => { if (open) void load(); });
</script>

<template>
  <Dialog :open="open" @update:open="value => { if (!applying) emit('update:open', value) }">
    <DialogContent class="max-w-2xl">
      <DialogHeader>
        <DialogTitle>{{ t('Завести клиентов из 1С') }}</DialogTitle>
        <DialogDescription>{{ t('Клиенты договоров и счетов 1С, которых нет в справочнике контрагентов ERP: без карточки их счета не видны ни в одной сделке.') }}</DialogDescription>
      </DialogHeader>
      <div class="dw-form">
        <div class="flex flex-col gap-1 text-xs font-medium">
          <span>{{ t('За какой период брать договоры и счета') }}</span>
          <Select
            :model-value="String(months)"
            :disabled="loading || applying"
            @update:model-value="(v) => { if (v != null) { months = Number(v); load(); } }"
          >
            <SelectTrigger :aria-label="t('За какой период брать договоры и счета')">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="[value, label] in MONTHS" :key="value" :value="String(value)">{{ label }}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <p v-if="loading" class="dw-muted" role="status">{{ t('Собираем список…') }}</p>
        <template v-else-if="preview">
          <p class="dw-muted"> {{ t('К заведению:') }} <b>{{ count }}</b> {{ t('· уже есть в ERP:') }} {{ preview.existing }}<template v-if="preview.duplicates.length"> {{ t('· дубли ИНН:') }} {{ preview.duplicates.length }}</template><template v-if="preview.unnamed.length"> {{ t('· без названия в 1С:') }} {{ preview.unnamed.length }} {{ t('— обновите данные из 1С') }}</template>
          </p>
          <div v-if="count" class="dw-table-scroll" style="max-height:320px;overflow-y:auto">
            <table class="dw-table">
              <thead><tr><th>{{ t('Название') }}</th><th>{{ t('ИНН / КПП') }}</th><th class="dw-numeric">{{ t('Счетов') }}</th><th class="dw-numeric">{{ t('Сумма') }}</th><th>{{ t('Последний') }}</th></tr></thead>
              <tbody>
                <tr v-for="item in preview.create" :key="item.inn">
                  <td>{{ item.title }}<div v-if="item.legalName" class="dw-muted">{{ item.legalName }}</div></td>
                  <td>{{ item.inn }}<div v-if="item.kpp" class="dw-muted">{{ t('КПП') }} {{ item.kpp }}</div></td>
                  <td class="dw-numeric">{{ item.invoices }}</td>
                  <td class="dw-numeric">{{ invoicedLabel(item) }}</td>
                  <td>{{ shortDate(item.lastAt, '') }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="dw-muted">{{ t('Заводить некого: у всех клиентов 1С за этот период карточки в ERP уже есть.') }}</p>
          <details v-if="preview.duplicates.length">
            <summary class="dw-muted">{{ t('Дубли ИНН — здесь не трогаем, объедините в «Дубли клиентов» (') }}{{ preview.duplicates.length }})</summary>
            <p v-for="item in preview.duplicates" :key="item.inn" class="dw-muted">{{ item.inn }} · {{ item.title ?? t('без названия') }} {{ t('· карточек:') }} {{ item.cards }}</p>
          </details>
          <ActionHelp v-if="count" v-bind="help" />
        </template>
        <p v-if="error" class="dw-error" role="alert">{{ error }}</p>
        <div class="dw-dialog-footer">
          <Button type="button" variant="outline" :disabled="applying" @click="emit('update:open', false)">{{ t('Закрыть') }}</Button>
          <Button type="button" :disabled="!count || loading || applying" @click="apply">{{ applying ? t('Заводим…') : t('Завести {v0}', { v0: `${count} ${tp(count, ['клиента', 'клиентов', 'клиентов'], ['client', 'clients'])}` }) }}</Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>
