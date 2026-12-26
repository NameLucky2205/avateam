<script setup lang="ts">
import { computed, ref } from 'vue';
import type { PartyVerification, WorkflowCaseDetail } from '@avateam/shared';
import { api } from '../api';
import { Button } from '@/components/ui/button';
import DadataSuggest from '../records/DadataSuggest.vue';
import PartyVerificationPanel from './PartyVerificationPanel.vue';
import { errorText, fieldText } from './format';
import { t } from '@/i18n';

const props = defineProps<{ detail: WorkflowCaseDetail }>();
const emit = defineEmits<{ refresh: []; 'open-record': [id: number] }>();
const searching = ref(false);
const busy = ref(false);
const error = ref('');
const verification = ref<PartyVerification | null>(null);
const hasInn = (): boolean => /^\d{10}(\d{2})?$/.test(fieldText(props.detail.party?.fields, 'inn'));
/** Сверка по ИНН из карточки; apply — какие расхождения взять из реестра. */
async function verify(applyDifferences = false): Promise<void> {
  if (!props.detail.party || busy.value) return;
  busy.value = true; error.value = '';
  try {
    const apply = applyDifferences && verification.value
      ? verification.value.fields.filter(field => field.result === 'differs').map(field => field.key) : [];
    const result = await api.verifyParty(props.detail.party.id, apply);
    verification.value = result.verification;
    emit('refresh');
  } catch (caught) { error.value = errorText(caught); }
  finally { busy.value = false; }
}
const text = (key: string) => fieldText(props.detail.party?.fields, key);
/** Реквизиты в одну строку каждый; полное наименование не показываем — оно есть в карточке. */
const requisites = computed(() => {
  const ogrn = text('ogrn');
  return [
    [text('kpp') ? t('ИНН / КПП') : t('ИНН'), [text('inn'), text('kpp')].filter(Boolean).join(' / ')],
    [ogrn.length === 15 ? t('ОГРНИП') : t('ОГРН'), ogrn], [t('Адрес'), text('legal_address')], [t('Руководитель'), text('ceo')],
    [t('Телефон'), text('phone')], [t('Почта'), text('email')],
  ] as const;
});
const bank = computed(() => [[t('Банк'), text('bank_name')], [t('БИК'), text('bank_bik')], [t('Р/с'), text('bank_account')], [t('К/с'), text('bank_corr')]] as const);
const hasBank = computed(() => bank.value.some(([, value]) => value));
async function enrich(suggestion: Record<string, unknown>): Promise<void> {
  if (!props.detail.party || busy.value) return;
  const inn = typeof suggestion.inn === 'string' ? suggestion.inn : '';
  if (!inn) { error.value = t('У выбранной организации нет ИНН. Выберите другую подсказку.'); return; }
  busy.value = true; error.value = '';
  try {
    await api.enrichParty(props.detail.party.id, inn, typeof suggestion.kpp === 'string' ? suggestion.kpp : undefined, typeof suggestion.ogrn === 'string' ? suggestion.ogrn : undefined);
    searching.value = false; busy.value = false; await verify();
  } catch (caught) { error.value = errorText(caught); }
  finally { busy.value = false; }
}
</script>

<template>
  <div v-if="!detail.party" class="dw-empty"><p>{{ t('Контрагент ещё не выбран.') }}</p><Button class="mt-3" variant="outline" @click="emit('open-record', detail.record.id)">{{ t('Выбрать в карточке') }}</Button></div>
  <template v-else>
    <section class="dw-section dw-compact">
      <div class="dw-section-top"><h2 class="dw-party">{{ detail.party.title }}</h2><Button variant="outline" size="sm" @click="emit('open-record', detail.party.id)">{{ t('Изменить') }}</Button></div>
      <dl class="dw-kv"><template v-for="[label, value] in requisites" :key="label"><dt>{{ label }}</dt><dd :class="{ 'dw-muted': !value }">{{ value || '—' }}</dd></template></dl>
      <div v-if="detail.capabilities.canEdit" class="mt-3 flex flex-wrap gap-2">
        <Button v-if="hasInn()" size="sm" :disabled="busy" @click="verify()">{{ busy ? t('Сверяем с реестром…') : t('Проверить в DaData') }}</Button>
        <Button size="sm" :variant="hasInn() ? 'ghost' : 'outline'" :disabled="busy" @click="searching = !searching">{{ hasInn() ? t('Найти другую организацию') : t('Найти в DaData') }}</Button>
      </div>
      <PartyVerificationPanel v-if="verification" :verification="verification" :busy="busy" :can-edit="detail.capabilities.canEdit" @apply="verify(true)" />
      <div v-if="searching && !busy" class="mt-3"><DadataSuggest kind="party" :label="t('Название компании или ИНН')" @pick="enrich" /></div>
      <p v-if="error" class="dw-error" role="alert">{{ error }}</p>
    </section>
    <section class="dw-section dw-compact">
      <div class="dw-section-top"><h2 class="dw-party">{{ t('Банковские реквизиты') }}</h2><Button variant="outline" size="sm" @click="emit('open-record', detail.party.id)">{{ t('Изменить') }}</Button></div>
      <dl v-if="hasBank" class="dw-kv"><template v-for="[label, value] in bank" :key="label"><dt>{{ label }}</dt><dd :class="{ 'dw-muted': !value }">{{ value || '—' }}</dd></template></dl>
      <p v-else class="dw-muted">{{ t('Не заполнены.') }}</p>
    </section>
    <section class="dw-section dw-compact"><h2 class="dw-party">{{ t('Контактные лица') }}</h2><div v-for="person in detail.contacts" :key="person.id" class="dw-row"><div class="dw-row-main"><strong>{{ person.title }}</strong><p>{{ [person.email, person.phone].filter(Boolean).join(' · ') || t('Контакты не заполнены') }}</p></div><Button variant="ghost" size="sm" @click="emit('open-record', person.id)">{{ t('Открыть') }}</Button></div><p v-if="!detail.contacts.length" class="dw-muted">{{ t('Контактных лиц пока нет. Добавьте связь с человеком в карточке контрагента.') }}</p></section>
  </template>
</template>
