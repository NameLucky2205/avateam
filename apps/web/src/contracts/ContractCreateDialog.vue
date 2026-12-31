<script setup lang="ts">
// «Создать договор»: типовой договор (партнёрский или NDA) по ИНН контрагента.
// Организация проверяется по ЕГРЮЛ до создания: статус виден сразу, а правило
// о недействующей организации (partyStatePolicy) — то же, что применит сервер.
// Форма только подсказывает — отказать может и сервер, и его отказ различаем по
// словесному коду, а не по тексту.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
  contractStubWarning, isValidInn, requisiteError,
  type ContractBankLookup, type ContractCreateRequest, type ContractCreateResult, type ContractFormInfo,
  type ContractKindKey, type ContractPartyLookup,
} from '@avateam/shared';
import { Download, Loader2, Plus } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import ActionHelp from '@/components/ActionHelp.vue';
import { downloadAttachment } from '../documents/api';
import { contractsApi, failureOf } from './contracts-api';
import { t } from '@/i18n';

const props = defineProps<{
  open: boolean;
  /** Карточка контрагента, из которой открыли окно (или контрагент сделки). */
  counterpartyId?: number | null;
  counterpartyTitle?: string | null;
  counterpartyInn?: string | null;
  counterpartyKpp?: string | null;
  counterpartySigner?: string | null;
  /** Сделка, к которой привяжется договор. */
  dealId?: number | null;
}>();
const emit = defineEmits<{
  'update:open': [value: boolean];
  created: [result: ContractCreateResult];
  /** «Открыть договор» / «Открыть контрагента» — карточку открывает родитель своим способом. */
  'open-record': [id: number];
}>();

const CREATE_HELP = {
  effect: t('Появится карточка договора с номером из реестра и файл .docx по шаблону. Нового контрагента заведём по данным ЕГРЮЛ, у существующего дополним пустые реквизиты.'),
  scope: t('Один договор и карточка его контрагента. Номер занимается в реестре договоров и повторно не выдаётся.'),
  undo: t('Удалите карточку договора — она попадёт в Корзину. Номер в реестре останется пропуском, следующий договор получит следующий номер.'),
};
const UNVERIFIED_LABEL = t('Создать без проверки по ЕГРЮЛ');

type LookupState = 'idle' | 'loading' | 'found' | 'not_found' | 'unavailable' | 'error';
type BankState = 'idle' | 'loading' | 'found' | 'not_found' | 'unavailable' | 'error';
type ContractPartyLookupWithCard = ContractPartyLookup & { savedSigner?: string | null };

const form = ref<ContractFormInfo | null>(null);
const formLoading = ref(false);
const formError = ref('');
const kind = ref<ContractKindKey>('partner');
const inn = ref('');
const kpp = ref('');
const UNSET_KPP = '__unset__';
const kppChoice = computed<string>({
  get: () => kpp.value || UNSET_KPP,
  set: (v) => { kpp.value = v === UNSET_KPP ? '' : v; },
});
const candidates = ref<ContractPartyLookupWithCard[]>([]);
const kppCandidates = computed(() => candidates.value.filter((item) => Boolean(item.kpp)));
const lookup = ref<LookupState>('idle');
const lookupMessage = ref('');
const signer = ref('');
/** Человек правил «в лице кого» сам — новая подсказка из ЕГРЮЛ его текст не затирает. */
const signerTouched = ref(false);
const bic = ref('');
const bank = ref<ContractBankLookup | null>(null);
const bankState = ref<BankState>('idle');
const bankMessage = ref('');
const account = ref('');
const docDate = ref('');
const validUntil = ref('');
/** NDA, п. 3: лица Стороны 2 с доступом (ФИО и email). Первая строка есть всегда. */
const persons = ref<Array<{ name: string; email: string }>>([{ name: '', email: '' }]);
/** NDA, п. 6: партнёрское соглашение. Пусто — сервер возьмёт последнее из реестра по этому контрагенту. */
const relatedNumber = ref('');
const relatedDate = ref('');
const confirmInactive = ref(false);
const confirmUnverified = ref(false);
/** Сервер отказал по статусу, которого форма не видела (статус сменился между проверкой и созданием). */
const serverAsksInactive = ref('');
const serverBlocked = ref('');
const busy = ref(false);
const error = ref('');
const result = ref<ContractCreateResult | null>(null);
const downloadError = ref('');

let formNo = 0;
let partyNo = 0;
let bankNo = 0;
let partyController: AbortController | undefined;
let bankController: AbortController | undefined;
let innTimer: ReturnType<typeof setTimeout> | undefined;
let bicTimer: ReturnType<typeof setTimeout> | undefined;

function localToday(): string {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

const innValue = computed(() => inn.value.trim());
/** КПП из карточки передаём только если это 9 цифр — некорректный КПП карточки не должен приводить к 400. */
const validPropKpp = computed(() => {
  const value = props.counterpartyKpp?.trim() ?? '';
  return /^\d{9}$/.test(value) ? value : '';
});
/** ИНН известен из карточки — править его здесь нельзя: сервер откажет «в карточке другой ИНН». */
const innLocked = computed(() => !!props.counterpartyId && !!props.counterpartyInn && isValidInn(props.counterpartyInn.trim()));
const innProblem = computed(() => (innValue.value.length >= 10 && !isValidInn(innValue.value) ? requisiteError('inn', innValue.value) : null));
const kindInfo = computed(() => form.value?.kinds.find((item) => item.key === kind.value) ?? null);
const dadataOff = computed(() => form.value?.dadata === false);
const party = computed<ContractPartyLookupWithCard | null>(() => {
  if (candidates.value.length === 1) return candidates.value[0]!;
  return candidates.value.find((item) => item.kpp === kpp.value) ?? null;
});
const savedCardSigner = computed(() => party.value?.savedSigner?.trim() || props.counterpartySigner?.trim() || '');
const partyLevel = computed(() => (serverBlocked.value ? 'block' : party.value?.policy.level ?? null));
const needsInactiveConfirm = computed(() => !serverBlocked.value && (party.value?.policy.level === 'confirm' || (!!serverAsksInactive.value && !!party.value)));
/** Проверить по ЕГРЮЛ нельзя: DaData не настроена или сейчас не отвечает. */
const unverified = computed(() => isValidInn(innValue.value) && (dadataOff.value || lookup.value === 'unavailable'));
const unverifiedText = computed(() => (dadataOff.value
  ? t('Проверка по ЕГРЮЛ не настроена: DaData не подключена на сервере. Статус организации и её реквизиты подтвердить нечем.')
  : lookupMessage.value || t('Сервис проверки по ЕГРЮЛ сейчас недоступен.')));

const accountValue = computed(() => account.value.replace(/\s+/g, ''));
const bicValue = computed(() => bic.value.trim());
const bicProblem = computed(() => (bicValue.value && !/^\d{9}$/.test(bicValue.value) ? t('БИК — 9 цифр') : null));
const accountProblem = computed(() => requisiteError('bank_account', accountValue.value));
const signerProblem = computed(() => {
  const value = signer.value.trim();
  return value && value.length < 3 ? t('Слишком коротко: укажите должность и ФИО в родительном падеже') : null;
});
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isNda = computed(() => kind.value === 'nda');
const filledPersons = computed(() => persons.value.map((p) => ({ name: p.name.trim(), email: p.email.trim() })).filter((p) => p.name || p.email));
const personsProblem = computed<string | null>(() => {
  if (!isNda.value) return null;
  if (!filledPersons.value.length) return t('NDA: укажите хотя бы одно лицо с доступом к конфиденциальной информации (п. 3).');
  const bad = filledPersons.value.find((p) => p.name.length < 3 || !EMAIL.test(p.email));
  return bad ? t('У каждого лица с доступом нужны ФИО и верный email.') : null;
});
const relatedProblem = computed<string | null>(() => (isNda.value && !!relatedNumber.value.trim() !== !!relatedDate.value
  ? t('Партнёрское соглашение: укажите и номер, и дату — или оставьте оба поля пустыми.') : null));
const datesProblem = computed(() => (validUntil.value && validUntil.value < (docDate.value || localToday())
  ? t('Срок действия раньше даты договора — проверьте даты') : null));

/** Почему «Создать» недоступна — показывается рядом с кнопкой; null — можно создавать. */
const blockReason = computed<string | null>(() => {
  if (!form.value) return formError.value ? t('Форма не загрузилась — повторите загрузку.') : t('Загружаем форму…');
  if (!form.value.canCreate) return t('У вас нет права создавать договоры. Обратитесь к администратору.');
  if (!innValue.value) return t('Укажите ИНН контрагента.');
  if (!isValidInn(innValue.value)) return innProblem.value ?? t('ИНН — 10 цифр у организации или 12 у ИП.');
  if (signerProblem.value) return signerProblem.value;
  if (personsProblem.value) return personsProblem.value;
  if (relatedProblem.value) return relatedProblem.value;
  if (bicProblem.value) return bicProblem.value;
  if (bankState.value === 'not_found') return bankMessage.value;
  if (accountProblem.value) return accountProblem.value;
  if (datesProblem.value) return datesProblem.value;
  if (unverified.value) {
    if (!props.counterpartyId) return t('Без проверки по ЕГРЮЛ договор создаётся только из карточки уже заведённого контрагента: названия и реквизитов взять неоткуда.');
    return confirmUnverified.value ? null : t('Отметьте «{v0}», если готовы проверить организацию сами.', { v0: UNVERIFIED_LABEL });
  }
  if (lookup.value === 'idle' || lookup.value === 'loading') return t('Проверяем организацию по ЕГРЮЛ…');
  if (lookup.value === 'error') return t('Организацию не удалось проверить — нажмите «Проверить по ЕГРЮЛ» ещё раз.');
  if (lookup.value === 'not_found') return t('Организация с таким ИНН не найдена в ЕГРЮЛ — проверьте цифры.');
  if (!party.value) return t('У этого ИНН несколько подразделений — выберите КПП.');
  if (partyLevel.value === 'block') return serverBlocked.value || party.value.policy.message;
  if (needsInactiveConfirm.value && !confirmInactive.value) return t('Организация не действующая: отметьте, что понимаете это, — иначе договор не создаётся.');
  return null;
});

function stopLookups(): void {
  clearTimeout(innTimer); clearTimeout(bicTimer);
  partyNo++; bankNo++;
  partyController?.abort(); bankController?.abort();
}

async function loadForm(): Promise<void> {
  const mine = ++formNo;
  formLoading.value = true; formError.value = '';
  try {
    const next = await contractsApi.form();
    if (mine !== formNo) return;
    form.value = next;
    if (!next.kinds.some((item) => item.key === kind.value) && next.kinds[0]) kind.value = next.kinds[0].key;
  } catch (caught) {
    if (mine !== formNo) return;
    form.value = null;
    const failure = failureOf(caught);
    formError.value = failure.status === 403 ? t('У вас нет доступа к типовым договорам. Обратитесь к администратору.') : failure.message;
  } finally {
    if (mine === formNo) formLoading.value = false;
  }
}

async function lookupParty(): Promise<void> {
  clearTimeout(innTimer);
  partyController?.abort();
  const mine = ++partyNo;
  candidates.value = []; kpp.value = ''; lookupMessage.value = '';
  confirmInactive.value = false; serverAsksInactive.value = ''; serverBlocked.value = '';
  const value = innValue.value;
  // Без DaData запрос вернёт отказ в любом случае — не дёргаем сервер, объяснение покажет форма.
  if (!isValidInn(value) || dadataOff.value) { lookup.value = 'idle'; return; }
  const request = new AbortController(); partyController = request;
  lookup.value = 'loading';
  const initialKpp = validPropKpp.value || null;
  try {
    const found = props.counterpartyId
      ? await contractsApi.party(value, initialKpp, request.signal, props.counterpartyId)
      : await contractsApi.party(value, initialKpp, request.signal);
    if (mine !== partyNo) return;
    candidates.value = found as ContractPartyLookupWithCard[];
    lookup.value = found.length ? 'found' : 'not_found';
  } catch (caught) {
    if (mine !== partyNo) return;
    const failure = failureOf(caught);
    // «Сервис недоступен» и «запрос не прошёл» лечатся по-разному: первое можно
    // обойти подтверждением, второе — только повтором.
    lookup.value = failure.code === 'dadata_unavailable' ? 'unavailable' : 'error';
    lookupMessage.value = failure.message;
  }
}
function onInnInput(): void {
  clearTimeout(innTimer);
  partyController?.abort(); partyNo++;
  candidates.value = []; kpp.value = ''; lookup.value = 'idle'; lookupMessage.value = '';
  confirmInactive.value = false; confirmUnverified.value = false; serverAsksInactive.value = ''; serverBlocked.value = '';
  if (isValidInn(innValue.value)) innTimer = setTimeout(() => { void lookupParty(); }, 400);
}

async function lookupBank(): Promise<void> {
  clearTimeout(bicTimer);
  bankController?.abort();
  const mine = ++bankNo;
  bank.value = null; bankMessage.value = '';
  if (!/^\d{9}$/.test(bicValue.value) || dadataOff.value) { bankState.value = 'idle'; return; }
  const request = new AbortController(); bankController = request;
  bankState.value = 'loading';
  try {
    const found = await contractsApi.bank(bicValue.value, request.signal);
    if (mine !== bankNo) return;
    bank.value = found; bankState.value = 'found';
  } catch (caught) {
    if (mine !== bankNo) return;
    const failure = failureOf(caught);
    bankState.value = failure.status === 404 ? 'not_found' : failure.code === 'dadata_unavailable' ? 'unavailable' : 'error';
    bankMessage.value = failure.message;
  }
}
function onBicInput(): void {
  clearTimeout(bicTimer);
  bankController?.abort(); bankNo++;
  bank.value = null; bankState.value = 'idle'; bankMessage.value = '';
  if (/^\d{9}$/.test(bicValue.value)) bicTimer = setTimeout(() => { void lookupBank(); }, 300);
}

function onSignerInput(): void { signerTouched.value = true; }
watch(party, (next) => {
  if (!signerTouched.value) {
    const saved = next?.savedSigner?.trim() || props.counterpartySigner?.trim() || '';
    signer.value = saved || (next?.signerSuggestion ?? '');
  }
  // В образце NDA доступ имеет сам руководитель — подставляем его в пустую первую строку; правится как угодно.
  const first = persons.value[0];
  if (next?.ceoName && first && !first.name && persons.value.length === 1) first.name = next.ceoName;
});
function addPerson(): void { if (persons.value.length < 20) persons.value.push({ name: '', email: '' }); }
function removePerson(index: number): void { persons.value.splice(index, 1); if (!persons.value.length) persons.value.push({ name: '', email: '' }); }

watch(() => props.open, async (open) => {
  stopLookups();
  if (!open) return;
  kind.value = 'partner';
  inn.value = props.counterpartyInn?.trim() ?? '';
  kpp.value = validPropKpp.value; candidates.value = []; lookup.value = 'idle'; lookupMessage.value = '';
  signer.value = props.counterpartySigner?.trim() ?? ''; signerTouched.value = false;
  bic.value = ''; bank.value = null; bankState.value = 'idle'; bankMessage.value = ''; account.value = '';
  docDate.value = localToday(); validUntil.value = '';
  persons.value = [{ name: '', email: '' }]; relatedNumber.value = ''; relatedDate.value = '';
  confirmInactive.value = false; confirmUnverified.value = false; serverAsksInactive.value = ''; serverBlocked.value = '';
  error.value = ''; result.value = null; downloadError.value = ''; busy.value = false;
  await loadForm();
  // ИНН пришёл из карточки — проверяем сразу, не заставляя нажимать кнопку.
  if (props.open && isValidInn(innValue.value)) await lookupParty();
}, { immediate: true });
onBeforeUnmount(() => { formNo++; stopLookups(); });

async function create(): Promise<void> {
  if (busy.value || blockReason.value) return;
  const body: ContractCreateRequest = { kind: kind.value, inn: innValue.value };
  if (candidates.value.length > 1 && kpp.value) body.kpp = kpp.value;
  else if (validPropKpp.value) body.kpp = validPropKpp.value;
  if (props.counterpartyId) body.counterpartyId = props.counterpartyId;
  if (props.dealId) body.dealId = props.dealId;
  if (docDate.value) body.docDate = docDate.value;
  if (validUntil.value) body.validUntil = validUntil.value;
  // Для существующей карточки отправляем подписанта только если пользователь
  // правил поле вручную — автоподсказка из ЕГРЮЛ не должна перезаписывать
  // сохранённого подписанта карточки (#551).
  if (signer.value.trim() && (!props.counterpartyId || signerTouched.value)) body.signer = signer.value.trim();
  if (isNda.value) {
    body.accessPersons = filledPersons.value;
    if (relatedNumber.value.trim() && relatedDate.value) { body.relatedNumber = relatedNumber.value.trim(); body.relatedDate = relatedDate.value; }
  }
  if (bicValue.value) body.bankBik = bicValue.value;
  if (accountValue.value) body.bankAccount = accountValue.value;
  if (needsInactiveConfirm.value && confirmInactive.value) body.confirmInactive = true;
  if (unverified.value && confirmUnverified.value) body.confirmUnverified = true;
  busy.value = true; error.value = '';
  try {
    const created = await contractsApi.create(body);
    result.value = created;
    emit('created', created);
  } catch (caught) {
    const failure = failureOf(caught);
    error.value = failure.message;
    if (failure.code === 'party_liquidated') serverBlocked.value = failure.message;
    else if (failure.code === 'party_inactive') { serverAsksInactive.value = failure.message; confirmInactive.value = false; }
    else if (failure.code === 'party_unverified' && failure.status === 409) {
      // DaData отвалилась между проверкой и созданием: дальше — только с явной отметкой.
      partyNo++; candidates.value = []; lookup.value = 'unavailable'; lookupMessage.value = failure.message; confirmUnverified.value = false;
    } else if (failure.code === 'kpp_required' || failure.code === 'party_not_found') {
      await lookupParty();
      error.value = failure.message;
    }
  } finally { busy.value = false; }
}

async function download(): Promise<void> {
  const file = result.value?.document;
  if (!file) return;
  downloadError.value = '';
  try { await downloadAttachment(file.attachmentId, file.filename); }
  catch (caught) { downloadError.value = failureOf(caught).message; }
}
function openRecord(id: number): void {
  emit('open-record', id);
  emit('update:open', false);
}

const stateTone = computed(() => {
  if (!party.value) return '';
  if (party.value.active) return 'border-transparent bg-status-success-bg text-status-success-fg';
  return party.value.policy.level === 'block'
    ? 'border-transparent bg-destructive text-destructive-foreground'
    : 'border-transparent bg-status-warning-bg text-status-warning-fg';
});
const branchLabel = (item: ContractPartyLookup): string =>
  `${item.kpp || t('без КПП')} — ${item.branch === 'main' ? t('головная организация') : item.branch === 'branch' ? t('филиал') : item.shortName}${item.address ? `, ${item.address}` : ''}`;
</script>

<template>
  <Dialog :open="open" @update:open="(value) => { if (!busy) emit('update:open', value) }">
    <DialogContent class="flex max-h-[90vh] flex-col overflow-hidden sm:max-w-2xl">
      <DialogHeader class="shrink-0">
        <DialogTitle>{{ result ? t('Договор создан') : t('Создать договор') }}</DialogTitle>
        <DialogDescription v-if="!result"> {{ t('Типовой договор по ИНН: организация проверяется по ЕГРЮЛ, реквизиты подставляются в шаблон.') }} <template v-if="counterpartyTitle"> {{ t('Контрагент:') }} {{ counterpartyTitle }}.</template>
          <template v-if="dealId"> {{ t('Договор будет связан со сделкой #') }}{{ dealId }}.</template>
        </DialogDescription>
      </DialogHeader>

      <!-- Результат -->
      <div v-if="result" class="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden text-sm" data-test="contract-result">
        <div class="grid min-h-0 flex-1 gap-3 overflow-y-auto pr-1">
        <dl class="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5">
          <dt class="text-muted-foreground">{{ t('Номер') }}</dt>
          <dd class="font-medium">{{ result.contract.number ?? t('ещё не присвоен') }}</dd>
          <dt class="text-muted-foreground">{{ t('Договор') }}</dt>
          <dd class="break-words">{{ result.contract.title }}<template v-if="result.contract.statusName"> · {{ result.contract.statusName }}</template></dd>
          <dt class="text-muted-foreground">{{ t('Контрагент') }}</dt>
          <dd class="break-words">
            <Button type="button" variant="link" size="xs" class="inline h-auto whitespace-normal break-words border-0 p-0 text-left text-sm font-normal" @click="openRecord(result.counterparty.id)">{{ result.counterparty.title }}</Button>
            <span class="text-muted-foreground"> — {{ result.counterparty.created ? t('карточка заведена по данным ЕГРЮЛ') : t('карточка уже была в справочнике') }}</span>
          </dd>
          <dt class="text-muted-foreground">{{ t('Статус в ЕГРЮЛ') }}</dt>
          <dd>{{ result.party.verified ? result.party.stateLabel : t('не проверялся') }}</dd>
        </dl>
        <Banner v-if="result.warnings.length" tone="warning" :title="t('Обратите внимание')">
          <ul class="mt-1 grid gap-1 pl-5">
            <li v-for="warning in result.warnings" :key="warning" class="list-disc">{{ warning }}</li>
          </ul>
        </Banner>
        <Banner v-if="!result.document" tone="danger" :title="t('Файл договора не сформирован: не хватает данных')">
          <ul v-if="result.missing.length" class="mt-1 grid gap-1 pl-5">
            <li v-for="item in result.missing" :key="item" class="list-disc">{{ item }}</li>
          </ul>
          <p class="mt-1"> {{ t('Карточка договора уже создана. Заполните недостающее, откройте договор и на вкладке «Документы» нажмите «Сформировать договор» — номер будет присвоен при формировании.') }} </p>
        </Banner>
        <p v-else class="text-muted-foreground">{{ t('Файл «') }}{{ result.document.filename }}{{ t('» сохранён в документах договора.') }} <template v-if="result.document.template"> {{ t('Шаблон: версия') }} {{ result.document.template.version }} (sha256 {{ result.document.template.sha256.slice(0, 8) }}).</template></p>
        <p v-if="downloadError" class="text-destructive" role="alert">{{ downloadError }}</p>
        </div>
        <DialogFooter class="shrink-0 border-t pt-3">
          <Button type="button" variant="ghost" size="default" @click="emit('update:open', false)">{{ t('Закрыть') }}</Button>
          <Button v-if="result.document" type="button" variant="outline" size="default" @click="download"><Download class="size-4" />{{ t('Скачать .docx') }}</Button>
          <Button type="button" variant="default" size="default" @click="openRecord(result.contract.id)">{{ t('Открыть договор') }}</Button>
        </DialogFooter>
      </div>

      <!-- Форма -->
      <form v-else class="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden text-sm" novalidate @submit.prevent="create">
        <div class="grid min-h-0 flex-1 gap-4 overflow-y-auto pr-1">
        <p v-if="formLoading && !form" class="text-muted-foreground" role="status">{{ t('Загружаем виды договоров и номера…') }}</p>
        <p v-if="formError" class="text-destructive" role="alert">
          {{ formError }} <Button type="button" variant="ghost" size="sm" @click="loadForm">{{ t('Повторить') }}</Button>
        </p>
        <Banner v-if="form && !form.canCreate" tone="danger"> {{ t('У вас нет права создавать договоры. Обратитесь к администратору.') }} </Banner>

        <fieldset v-if="form" class="grid gap-2" :disabled="busy">
          <legend class="mb-1 font-medium">{{ t('Вид договора') }}</legend>
          <div class="grid gap-2 sm:grid-cols-2">
            <label v-for="item in form.kinds" :key="item.key"
              class="flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2"
              :class="kind === item.key ? 'border-primary bg-primary/5' : 'border-border'">
              <input v-model="kind" type="radio" name="contract-kind" :value="item.key" class="mt-1 accent-primary">
              <span class="min-w-0">
                <span class="block font-medium">{{ t(item.label) }}</span>
                <span class="block text-xs text-muted-foreground">{{ t('будет присвоен №') }} {{ item.nextNumber }}</span>
              </span>
            </label>
          </div>
          <Banner v-if="kindInfo?.stub" tone="warning" data-test="stub-warning">
            {{ contractStubWarning() }}
          </Banner>
        </fieldset>

        <div class="grid gap-2">
          <div class="flex flex-wrap items-end gap-2">
            <label class="grid min-w-0 flex-1 gap-1">{{ t('ИНН контрагента') }} <Input v-model="inn" name="inn" inputmode="numeric" maxlength="12" autocomplete="off" :placeholder="t('10 цифр у организации, 12 у ИП')"
                :readonly="innLocked" :disabled="busy" :aria-invalid="innProblem ? 'true' : undefined" @input="onInnInput" />
            </label>
            <Button type="button" variant="outline" size="default" :disabled="busy || lookup === 'loading' || !isValidInn(innValue) || dadataOff" @click="lookupParty">
              <Loader2 v-if="lookup === 'loading'" class="size-4 animate-spin" />{{ t('Проверить по ЕГРЮЛ') }} </Button>
          </div>
          <p v-if="innLocked" class="text-xs text-muted-foreground">{{ t('ИНН взят из карточки контрагента. Если он неверный — исправьте его в карточке.') }}</p>
          <p v-if="innProblem" class="text-xs text-destructive" role="alert">{{ innProblem }}</p>
          <p v-if="lookup === 'loading'" class="text-xs text-muted-foreground" role="status">{{ t('Проверяем организацию по ЕГРЮЛ…') }}</p>
          <Banner v-if="lookup === 'not_found'" tone="danger"> {{ t('Организация с ИНН') }} {{ innValue }} {{ t('не найдена в ЕГРЮЛ. Проверьте цифры: договор с ненайденной организацией не создаётся.') }} </Banner>
          <p v-if="lookup === 'error'" class="text-destructive" role="alert">{{ lookupMessage }}</p>

          <Banner v-if="unverified" tone="warning" data-test="unverified">
            <div class="grid gap-2">
              <p>{{ unverifiedText }}</p>
              <label v-if="counterpartyId" class="flex items-start gap-2 text-foreground">
                <input v-model="confirmUnverified" type="checkbox" name="confirmUnverified" class="mt-0.5 size-4 accent-primary" :disabled="busy">
                <span>{{ UNVERIFIED_LABEL }} {{ t('— статус организации и реквизиты проверю сам') }}</span>
              </label>
              <p v-else class="text-foreground"> {{ t('Без проверки договор создаётся только из карточки уже заведённого контрагента: откройте её и нажмите «Создать договор» там.') }} </p>
            </div>
          </Banner>

          <div v-if="candidates.length > 1" class="grid gap-1">
            <span>{{ t('КПП подразделения') }}</span>
            <Select v-model="kppChoice" name="kpp" :disabled="busy">
              <SelectTrigger class="w-full min-w-0" :aria-label="t('КПП подразделения')">
                <SelectValue class="truncate" :placeholder="t('У этого ИНН несколько подразделений — выберите')" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem :value="UNSET_KPP">{{ t('У этого ИНН несколько подразделений — выберите') }}</SelectItem>
                <SelectItem v-for="item in kppCandidates" :key="item.kpp" :value="item.kpp">{{ branchLabel(item) }}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <section v-if="party" class="grid gap-2 rounded-md border p-3" :aria-label="t('Организация по данным ЕГРЮЛ')" data-test="party-card">
            <div class="flex flex-wrap items-start gap-2">
              <div class="mr-auto min-w-0">
                <p class="break-words font-medium">{{ party.shortName }}</p>
                <p class="break-words text-xs text-muted-foreground">{{ party.fullName }}</p>
              </div>
              <Badge :class="stateTone" data-test="party-state">{{ party.stateLabel }}</Badge>
            </div>
            <dl class="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
              <dt class="text-muted-foreground">{{ t('ИНН / КПП') }}</dt><dd class="tabular-nums">{{ party.inn }} / {{ party.kpp || '—' }}</dd>
              <dt class="text-muted-foreground">{{ t('ОГРН') }}</dt><dd class="tabular-nums">{{ party.ogrn || '—' }}</dd>
              <dt class="text-muted-foreground">{{ t('Адрес') }}</dt><dd class="break-words">{{ party.address || '—' }}</dd>
              <dt class="text-muted-foreground">{{ t('Руководитель') }}</dt>
              <dd class="break-words">{{ party.ceoName ?? '—' }}<template v-if="party.ceoPost">, {{ party.ceoPost.toLowerCase() }}</template></dd>
            </dl>
            <Banner
              v-if="!party.active || serverBlocked || serverAsksInactive"
              :tone="partyLevel === 'block' ? 'danger' : 'warning'"
              data-test="party-warning"
            >
              <div class="grid gap-2">
                <p class="font-medium">{{ serverBlocked || party.policy.message || serverAsksInactive }}</p>
                <label v-if="needsInactiveConfirm" class="flex items-start gap-2 text-foreground">
                  <input v-model="confirmInactive" type="checkbox" name="confirmInactive" class="mt-0.5 size-4 accent-primary" :disabled="busy">
                  <span>{{ t('Понимаю, что организация не действующая, создать всё равно') }}</span>
                </label>
              </div>
            </Banner>
          </section>
        </div>

        <label class="grid gap-1">{{ t('В лице кого (родительный падеж)') }} <Input v-model="signer" name="signer" maxlength="300" :disabled="busy" :placeholder="t('Генерального директора Иванова Ивана Ивановича, действующего на основании Устава')"
            @input="onSignerInput" />
          <span v-if="!signerTouched && savedCardSigner" class="text-xs text-muted-foreground">{{ t('Подписант взят из карточки контрагента. Измените поле, если нужен другой.') }}</span>
          <span v-else-if="party?.signerSuggestion" class="text-xs text-muted-foreground">{{ t('Проверьте падеж: подсказка собрана автоматически из ЕГРЮЛ.') }}</span>
          <span v-else class="text-xs text-muted-foreground">{{ t('Укажите должность и ФИО подписанта в родительном падеже.') }}</span>
          <span v-if="signerProblem" class="text-xs text-destructive" role="alert">{{ signerProblem }}</span>
        </label>

        <fieldset class="grid gap-2" :disabled="busy">
          <legend class="mb-1 font-medium">{{ t('Банк контрагента') }} <span class="font-normal text-muted-foreground">{{ t('— необязательно') }}</span></legend>
          <div class="grid gap-3 sm:grid-cols-2">
            <label class="grid gap-1">{{ t('БИК') }} <Input v-model="bic" name="bankBik" inputmode="numeric" maxlength="9" autocomplete="off" :placeholder="t('9 цифр')"
                :aria-invalid="bicProblem ? 'true' : undefined" @input="onBicInput" />
            </label>
            <label class="grid gap-1">{{ t('Расчётный счёт') }} <Input v-model="account" name="bankAccount" inputmode="numeric" maxlength="40" autocomplete="off" :placeholder="t('20 цифр')"
                :aria-invalid="accountProblem ? 'true' : undefined" />
            </label>
          </div>
          <p v-if="bicProblem" class="text-xs text-destructive" role="alert">{{ bicProblem }}</p>
          <p v-if="accountProblem" class="text-xs text-destructive" role="alert">{{ accountProblem }}</p>
          <p v-if="bankState === 'loading'" class="text-xs text-muted-foreground" role="status">{{ t('Ищем банк по БИК…') }}</p>
          <p v-if="bank" class="rounded-md border px-3 py-2 text-xs" data-test="bank-card">
            <span class="block font-medium">{{ bank.name }}</span>
            <span class="block text-muted-foreground">{{ t('Корр. счёт:') }} {{ bank.correspondentAccount ?? '—' }} · {{ bank.city ?? t('город не указан') }}</span>
            <span v-if="!bank.correspondentAccount" class="mt-1 block text-status-warning-fg">{{ t('У банка в справочнике не указан корр. счёт — при смене БИК прежний корр. счёт карточки будет очищен.') }}</span>
            <span v-if="!bank.active" class="mt-1 block text-status-warning-fg">{{ t('Банк значится недействующим (отозвана лицензия или ликвидирован) — проверьте реквизиты.') }}</span>
          </p>
          <p v-if="bankState === 'not_found'" class="text-xs text-destructive" role="alert">{{ bankMessage }}</p>
          <p v-if="bankState === 'unavailable' || bankState === 'error'" class="text-xs text-status-warning-fg" role="status">
            {{ bankMessage }} {{ t('БИК и счёт сохранятся как введены; при смене БИК прежние название банка и корр. счёт будут очищены, заполните их в карточке контрагента.') }} </p>
          <p v-if="dadataOff && bicValue" class="text-xs text-status-warning-fg" role="status"> {{ t('Справочник банков не подключён: при смене БИК прежние название банка и корр. счёт будут очищены, заполните их в карточке контрагента.') }} </p>
          <p v-if="!bicValue && !accountValue" class="text-xs text-muted-foreground"> {{ t('Без банка реквизиты контрагента в договоре останутся пустыми (если их нет в его карточке).') }} </p>
        </fieldset>

        <fieldset v-if="isNda" class="grid gap-2 rounded-md border px-3 py-2" data-test="nda-fields">
          <legend class="px-1 text-xs font-medium text-muted-foreground">{{ t('Для NDA') }}</legend>
          <p class="text-xs text-muted-foreground">{{ t('Лица Стороны 2 с доступом к конфиденциальной информации (п. 3 соглашения):') }}</p>
          <div v-for="(person, index) in persons" :key="index" class="flex flex-wrap items-end gap-2" data-test="person-row">
            <label class="grid min-w-0 flex-1 gap-1 text-xs">{{ t('ФИО') }} <Input v-model="person.name" name="personName" maxlength="200" autocomplete="off" :disabled="busy" :placeholder="t('Иванов Иван Иванович')" />
            </label>
            <label class="grid min-w-0 flex-1 gap-1 text-xs">Email
              <Input v-model="person.email" name="personEmail" type="email" maxlength="200" autocomplete="off" :disabled="busy" placeholder="ivanov@company.ru" />
            </label>
            <Button type="button" variant="ghost" size="sm" :disabled="busy || (persons.length === 1 && !person.name && !person.email)"
              :aria-label="t('Убрать лицо {v0}', { v0: index + 1 })" @click="removePerson(index)">{{ t('Убрать') }}</Button>
          </div>
          <div><Button type="button" variant="outline" size="sm" :disabled="busy || persons.length >= 20" @click="addPerson"><Plus class="size-4" />{{ t('Добавить лицо') }}</Button></div>
          <p v-if="personsProblem" class="text-xs text-destructive" role="alert">{{ personsProblem }}</p>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('Партнёрское соглашение, на которое ссылается п. 6 (срок обязательств — пять лет с даты его прекращения). Оставьте пустым — возьмём последнее партнёрское соглашение этого контрагента из реестра.') }}</p>
          <div class="grid gap-3 sm:grid-cols-2">
            <label class="grid gap-1 text-xs">{{ t('Номер партнёрского соглашения') }} <Input v-model="relatedNumber" name="relatedNumber" maxlength="60" autocomplete="off" :disabled="busy" :placeholder="t('например, 01')" />
            </label>
            <label class="grid gap-1 text-xs">{{ t('Дата партнёрского соглашения') }} <input v-model="relatedDate" name="relatedDate" type="date" class="h-9 rounded-md border bg-background px-2" :disabled="busy">
            </label>
          </div>
          <p v-if="relatedProblem" class="text-xs text-destructive" role="alert">{{ relatedProblem }}</p>
        </fieldset>

        <div class="grid gap-3 sm:grid-cols-2">
          <label class="grid gap-1">{{ t('Дата договора') }} <input v-model="docDate" name="docDate" type="date" class="h-9 rounded-md border bg-background px-2" :disabled="busy">
          </label>
          <label class="grid gap-1">{{ t('Срок действия до (необязательно)') }} <input v-model="validUntil" name="validUntil" type="date" class="h-9 rounded-md border bg-background px-2" :disabled="busy" :min="docDate || localToday()">
          </label>
        </div>
        <p v-if="datesProblem" class="text-xs text-destructive" role="alert">{{ datesProblem }}</p>

        <ActionHelp v-bind="CREATE_HELP" />
        <p v-if="error" class="text-destructive" role="alert" data-test="create-error">{{ error }}</p>
        <p v-if="blockReason && form" class="text-xs text-muted-foreground" data-test="block-reason">{{ blockReason }}</p>
        </div>
        <DialogFooter class="shrink-0 border-t pt-3">
          <Button type="button" variant="ghost" size="default" :disabled="busy" @click="emit('update:open', false)">{{ t('Отмена') }}</Button>
          <Button type="submit" variant="default" size="default" :disabled="busy || !!blockReason" data-test="create">
            <Loader2 v-if="busy" class="size-4 animate-spin" />{{ busy ? t('Создаём…') : t('Создать') }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>
