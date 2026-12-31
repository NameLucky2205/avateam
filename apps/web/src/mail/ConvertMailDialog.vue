<script setup lang="ts">
// Диалог конвертации письма в сделку/договор.
// Поля предзаполняются из письма (отправитель → контакт, домен → юрлицо,
// тема → название) и полностью редактируемы. На submit вызывает
// api.mail.convert и эмитит результат наверх. Чистый TS, иммутабельные обновления.
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { decimalOrNull, numberFieldError } from '@avateam/shared';
import { api, type MailConvertInput, type MailConvertResult, type MailMessageDetail } from '../api';
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import {
  TrendingUp, FileText, ListTodo, Building2, User, Paperclip, Loader2, Code2,
} from '@/components/icons';
import { counterpartOf, isValidEmail } from './convert-mail';
import { conversionRequest } from './conversion-request';
import { currentUser } from '../auth';
import { canBeAssigned } from '../lib/people';
import { useMail } from './use-mail';
import { useMailSettings } from './use-mail-settings';
import { t } from '@/i18n';

type ConvertTarget = 'task' | 'dev_task' | 'lead' | 'deal' | 'contract' | 'ticket';
const NO_ASSIGNEE = '__none__';

function onAssigneeSelect(v: unknown): void {
  if (typeof v !== 'string') return;
  form.assigneeId = v === NO_ASSIGNEE ? null : (Number(v) || null);
}

// Склонения названия типа по падежам (для заголовка / кнопки / тостов).
/*
 * Падежи нужны разные: «Создать задачу» — винительный, «Название задачи» —
 * родительный. Общий винительный давал в форме «НАЗВАНИЕ ЗАДАЧУ».
 */
const TARGET_LABELS: Readonly<
  Record<ConvertTarget, { accusative: string; genitive: string; nominative: string }>
> = {
  task: { accusative: t('задачу'), genitive: t('задачи'), nominative: t('Задача') },
  dev_task: { accusative: t('задачу разработки'), genitive: t('задачи разработки'), nominative: t('Задача разработки') },
  lead: { accusative: t('лид'), genitive: t('лида'), nominative: t('Лид') },
  deal: { accusative: t('сделку'), genitive: t('сделки'), nominative: t('Сделка') },
  contract: { accusative: t('договор'), genitive: t('договора'), nominative: t('Договор') },
  ticket: { accusative: t('обращение'), genitive: t('обращения'), nominative: t('Обращение') },
};

const props = defineProps<{
  open: boolean;
  target: ConvertTarget;
  message: MailMessageDetail | null;
}>();

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'created', result: MailConvertResult): void;
}>();

// ── состояние формы (плоский reactive, обновляем поля точечно) ──
interface ConvertForm {
  /** Привязать контакт (найти по адресу или завести). */
  withContact: boolean;
  contactName: string;
  contactEmail: string;
  /** Привязать юрлицо (найти по названию или завести). */
  withCompany: boolean;
  companyName: string;
  title: string;
  nextAction: string;
  amount: string;        // строка инпута, в число конвертируем на submit
  number: string;        // № договора
  assigneeId: number | null;  // задача: исполнитель (обязателен по правилам задач)
  dueDate: string;            // задача: срок, YYYY-MM-DD (обязателен по правилам задач)
  copyAttachments: boolean;
}

const form = reactive<ConvertForm>({
  withContact: true,
  contactName: '',
  contactEmail: '',
  withCompany: false,
  companyName: '',
  title: '',
  nextAction: '',
  amount: '',
  number: '',
  assigneeId: null,
  dueDate: '',
  copyAttachments: true,
});

// Флаг выполнения запроса конвертации (блокирует кнопки и закрытие).
const busy = ref(false);
let formVersion = 0;
const convert = conversionRequest();

// Сотрудники — для выбора исполнителя задачи. Грузим один раз при первом
// открытии: список нужен только здесь и только для задачи.
const users = ref<Array<{ id: number; name: string }>>([]);
async function ensureUsers(): Promise<void> {
  if (users.value.length) return;
  try {
    users.value = (await api.users()).filter(canBeAssigned);
  } catch {
    // Без списка форма всё равно работает: исполнителем станет текущий человек.
  }
}

/** Срок по умолчанию — завтра. Правила требуют срок у каждой задачи. */
function tomorrow(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const hasDevAccess = computed<boolean>(() => {
  const allowed = currentUser.value?.sections;
  return !Array.isArray(allowed) || allowed.includes('dev');
});

function resolveTarget(raw: ConvertTarget): ConvertTarget {
  return raw === 'dev_task' && !hasDevAccess.value ? 'task' : raw;
}

const activeTarget = ref<ConvertTarget>(resolveTarget(props.target));

const availableTargets = computed<Array<{ value: ConvertTarget; label: string }>>(() => {
  const list: Array<{ value: ConvertTarget; label: string }> = [
    { value: 'task', label: t('Задача') },
  ];
  if (hasDevAccess.value) {
    list.push({ value: 'dev_task', label: t('Задача разработки') });
  }
  list.push(
    { value: 'ticket', label: t('Обращение') },
    { value: 'lead', label: t('Лид') },
    { value: 'deal', label: t('Сделка') },
    { value: 'contract', label: t('Договор') },
  );
  return list;
});

function onTargetSelect(v: unknown): void {
  if (typeof v !== 'string' || busy.value) return;
  const next = v as ConvertTarget;
  if (next === 'dev_task' && !hasDevAccess.value) return;
  activeTarget.value = next;
  if (next !== 'deal' && next !== 'contract') form.amount = '';
  if (next === 'task') void ensureUsers();
  if (next === 'dev_task') {
    form.withContact = false;
    form.withCompany = false;
  }
}

const attachmentCount = computed<number>(() => props.message?.attachments.length ?? 0);

const isContract = computed<boolean>(() => activeTarget.value === 'contract');
const isTask = computed<boolean>(() => activeTarget.value === 'task');
const isDevTask = computed<boolean>(() => activeTarget.value === 'dev_task');
const isDeal = computed<boolean>(() => activeTarget.value === 'deal');
/** Обращение: название — из письма, юрлицо — привязывают в самом обращении; поля не нужны. */
const isTicket = computed<boolean>(() => activeTarget.value === 'ticket');
// Сумму показываем только для сделки и договора (не для задачи).
const showAmount = computed<boolean>(() => activeTarget.value === 'deal' || activeTarget.value === 'contract');

const targetAccusative = computed<string>(() => TARGET_LABELS[activeTarget.value].accusative);
const targetGenitive = computed<string>(() => TARGET_LABELS[activeTarget.value].genitive);

const dialogTitle = computed<string>(() => t('Создать {v0} из письма', { v0: targetAccusative.value }));

const submitLabel = computed<string>(() => t('Создать {v0}', { v0: targetAccusative.value }));

// Контакт у обращения обязателен: переписка держится на адресе клиента.
const contactRequired = computed<boolean>(() => isTicket.value);
const linkContact = computed<boolean>(() => contactRequired.value || form.withContact);
// Юрлицо будет привязано (найдено по названию или заведено).
const willCreateCompany = computed<boolean>(() => !isTicket.value && !isDevTask.value && form.withCompany && form.companyName.trim().length > 0);

// Свои адреса — ни контактом, ни юрлицом по своему домену (жучок №197).
const mail = useMail();
const mailSettings = useMailSettings();
function ownAddresses(message: MailMessageDetail): string[] {
  return [
    ...mail.mailAccounts.value.map((b) => b.email),
    mailSettings.settings.value.email,
    message.mailboxEmail ?? '',
  ].filter((e) => e.length > 0);
}

// Во входящем письме от коллеги или в исходящем без внешних адресатов
// предлагать некого — говорим об этом, а не подставляем самого себя.
const noCounterpart = ref(false);

// ── предзаполнение при открытии / смене письма ──
function prefillFrom(message: MailMessageDetail | null): void {
  if (!message) return;
  const party = counterpartOf(message, ownAddresses(message));
  noCounterpart.value = party == null;
  form.withContact = !isDevTask.value && party != null;
  form.contactName = party?.name ?? '';
  form.contactEmail = party?.email ?? '';
  form.companyName = party?.company ?? '';
  form.withCompany = !isDevTask.value && form.companyName.length > 0;
  form.title = message.subject.trim();
  form.amount = '';
  form.nextAction = '';
  form.number = '';
  form.assigneeId = currentUser.value?.id ?? null;
  form.dueDate = tomorrow();
  form.copyAttachments = message.attachments.length > 0;
}

watch(
  [() => props.open, () => props.message?.id, () => props.target],
  ([open]) => {
    // Поздний ответ от предыдущего письма не должен открыть старую карточку
    // поверх нового диалога или снять блокировку его кнопок.
    formVersion++;
    busy.value = false;
    activeTarget.value = resolveTarget(props.target);
    if (open) {
      prefillFrom(props.message);
      if (activeTarget.value === 'task') void ensureUsers();
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => { formVersion++; });

// ── валидация на границе ──
const emailValid = computed<boolean>(() => !linkContact.value || isValidEmail(form.contactEmail.trim()));
const titleValid = computed<boolean>(() => isTicket.value || form.title.trim().length > 0);
// У задачи исполнитель и срок обязательны — так устроены правила задач, и без
// них сервер отказывает. Форма обязана спросить их здесь, а не падать ошибкой.
const taskFieldsValid = computed<boolean>(
  () => activeTarget.value !== 'task' || (form.assigneeId != null && form.dueDate.trim().length > 0),
);
const dealFieldsValid = computed<boolean>(() => !isDeal.value || form.nextAction.trim().length > 0);
const canSubmit = computed<boolean>(
  () => props.open && !!props.message && emailValid.value && titleValid.value && taskFieldsValid.value && dealFieldsValid.value && (!isDevTask.value || hasDevAccess.value) && !busy.value,
);

// Input type="number" может отдавать number (Vue приводит v-model), поэтому raw: unknown.
/** Сумма из поля: общее правило разбора (decimal.ts) — «1 234,50», без «1e5» (GitLab #98). */
function parseAmount(raw: unknown): number | null {
  return decimalOrNull(raw);
}

function close(): void {
  emit('update:open', false);
}

function successMessage(result: MailConvertResult): string {
  if (result.objectTypeKey === 'dev_task' || activeTarget.value === 'dev_task') {
    const parts = [t('Задача #{v0} создана в Разработке → Разбор', { v0: result.recordId })];
    if (result.attachmentsCopied > 0) parts.push(t('вложений перенесено: {v0}', { v0: result.attachmentsCopied }));
    return parts.join(' · ');
  }
  const kind = (TARGET_LABELS[result.objectTypeKey] ?? TARGET_LABELS.task).nominative;
  // Договор — «создан», обращение — «создано», задача и сделка — «создана».
  const verb = result.objectTypeKey === 'contract' ? t('создан') : result.objectTypeKey === 'ticket' ? t('создано') : t('создана');
  const parts = [result.objectTypeKey === 'ticket'
    ? (result.created === false ? t('Письмо добавлено в обращение №{v0}', { v0: result.recordId }) : t('Создано обращение №{v0}', { v0: result.recordId }))
    : `${kind} «${result.title}» ${verb}`];
  if (result.companyId != null) parts.push(t('юрлицо привязано'));
  if (result.attachmentsCopied > 0) parts.push(t('вложений перенесено: {v0}', { v0: result.attachmentsCopied }));
  return parts.join(' · ');
}

async function submit(): Promise<void> {
  const message = props.message;
  if (!message || !canSubmit.value) return;

  // Неразборчивая сумма не должна молча стать «без суммы»: называем ошибку
  // тем же текстом, что сервер. Поле amount есть только у сделки и договора (#674).
  if (showAmount.value) {
    const amountError = numberFieldError({ key: 'amount', name: t('Сумма'), type: 'money' }, form.amount);
    if (amountError) { toast.error(amountError); return; }
  }
  const companyName = willCreateCompany.value ? form.companyName.trim() : '';
  const body: MailConvertInput = {
    target: activeTarget.value,
    title: form.title.trim(),
    withContact: linkContact.value,
    contactName: linkContact.value ? form.contactName.trim() : '',
    contactEmail: linkContact.value ? form.contactEmail.trim() : '',
    companyName: companyName || null,
    amount: showAmount.value ? parseAmount(form.amount) : null,
    nextAction: isDeal.value ? form.nextAction.trim() : undefined,
    number: isContract.value ? (form.number.trim() || null) : null,
    copyAttachments: attachmentCount.value > 0 ? form.copyAttachments : false,
  };

  if (isTask.value) {
    if (form.assigneeId != null) body.assigneeIds = [form.assigneeId];
    // Срок отправляем концом выбранного дня по местному времени.
    const [y, m, d] = form.dueDate.split('-').map(Number);
    if (y && m && d) body.dueAt = new Date(y, m - 1, d, 18, 0, 0, 0).toISOString();
  }

  const version = formVersion;
  busy.value = true;
  try {
    const result = await convert(message.id, body);
    if (version !== formVersion) return;
    toast.success(successMessage(result));
    emit('created', result);
    close();
  } catch (e) {
    if (version !== formVersion) return;
    toast.error(e instanceof Error ? e.message : t('Не удалось создать запись из письма'));
  } finally {
    if (version === formVersion) busy.value = false;
  }
}

function onOpenChange(v: boolean): void {
  if (busy.value) return; // не закрываем во время запроса
  emit('update:open', v);
}
</script>

<template>
  <Dialog :open="open" @update:open="onOpenChange">
    <DialogContent class="sm:max-w-lg" :description="dialogTitle">
      <DialogHeader>
        <DialogTitle class="flex items-center gap-2">
          <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <Code2 v-if="isDevTask" class="size-4" />
            <ListTodo v-else-if="isTask" class="size-4" />
            <FileText v-else-if="isContract" class="size-4" />
            <TrendingUp v-else class="size-4" />
          </span>
          {{ dialogTitle }}
        </DialogTitle>
        <DialogDescription>
          <template v-if="isTicket">{{ t('Письмо попадёт в открытое обращение этого контакта по почте. Если такого обращения нет, создадим новое.') }}</template>
          <template v-else-if="isDevTask">{{ t('Письмо станет задачей в разделе «Разработка → Разбор» — без создания обращения в техподдержке.') }}</template>
          <template v-else> {{ t('Проверьте данные — будет создана запись') }}{{ linkContact ? t(', привязан контакт') : '' }}{{ willCreateCompany ? t(' и юрлицо') : '' }}{{ t('. Контакт и юрлицо, которые уже есть в справочнике, найдутся по адресу и названию — новых не заведём.') }} </template>
        </DialogDescription>
      </DialogHeader>

      <div class="grid gap-4 py-1">
        <!-- Тип создаваемой записи -->
        <div class="space-y-1.5">
          <Label for="cm-target" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Тип записи') }} </Label>
          <Select :model-value="activeTarget" :disabled="busy" @update:model-value="onTargetSelect">
            <SelectTrigger id="cm-target" class="h-9 w-full min-w-0" :aria-label="t('Тип записи')" data-test="convert-target-select">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="opt in availableTargets" :key="opt.value" :value="opt.value">{{ opt.label }}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <!-- Контактное лицо -->
        <div class="space-y-2 rounded-lg border border-border bg-muted/30 p-3">
          <label class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <Checkbox
              v-if="!contactRequired"
              :disabled="busy"
              :model-value="form.withContact"
              :aria-label="t('Привязать контактное лицо')"
              @update:model-value="form.withContact = $event === true"
            />
            <User class="size-3.5" /> {{ t('Контактное лицо') }} </label>
          <p v-if="noCounterpart" class="text-xs text-muted-foreground"> {{ t('В письме нет внешнего адресата — укажите контакт вручную') }} <template v-if="!contactRequired">{{ t('или создайте запись без него') }}</template>.
          </p>
          <div v-if="linkContact" class="grid gap-3 sm:grid-cols-2">
            <div class="space-y-1.5">
              <Label for="cm-name" class="text-xs text-muted-foreground">{{ t('Имя') }}</Label>
              <Input id="cm-name" v-model="form.contactName" :disabled="busy" :placeholder="t('Имя контакта')" />
            </div>
            <div class="space-y-1.5">
              <Label for="cm-email" class="text-xs text-muted-foreground">Email</Label>
              <Input id="cm-email" v-model="form.contactEmail" :disabled="busy" type="email" placeholder="name@example.com" />
              <p v-if="form.contactEmail.trim() && !emailValid" class="text-xs text-destructive"> {{ t('Укажите корректный email.') }} </p>
            </div>
          </div>
        </div>

        <!-- Юрлицо -->
        <div v-if="!isTicket && !isDevTask" class="space-y-1.5">
          <label class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <Checkbox
              :disabled="busy"
              :model-value="form.withCompany"
              :aria-label="t('Привязать юрлицо')"
              @update:model-value="form.withCompany = $event === true"
            />
            <Building2 class="size-3.5" /> {{ t('Юрлицо (организация)') }} </label>
          <template v-if="form.withCompany">
            <Input id="cm-company" v-model="form.companyName" :disabled="busy" :aria-label="t('Название юрлица')" :placeholder="t('Название организации')" />
            <p v-if="willCreateCompany" class="flex items-center gap-1 text-xs text-primary">
              <Building2 class="size-3" /> {{ t('Привяжем юрлицо «') }}{{ form.companyName.trim() }}»
            </p>
          </template>
        </div>

        <!-- Название -->
        <div v-if="!isTicket" class="space-y-1.5">
          <Label for="cm-title" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Название') }} {{ targetGenitive }}
          </Label>
          <Input id="cm-title" v-model="form.title" :disabled="busy" :placeholder="t('Название записи')" />
          <p v-if="!titleValid" class="text-xs text-destructive">{{ t('Название обязательно.') }}</p>
        </div>

        <div v-if="isDeal" class="space-y-1.5">
          <Label for="cm-next-action" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Следующее действие') }} </Label>
          <Input id="cm-next-action" v-model="form.nextAction" :disabled="busy" maxlength="2000" :placeholder="t('Например: позвонить клиенту завтра')" />
          <p v-if="!dealFieldsValid" class="text-xs text-destructive">{{ t('Укажите следующее действие по сделке.') }}</p>
        </div>

        <!-- Исполнитель и срок: у задачи обязательны -->
        <div v-if="isTask" class="grid gap-3 sm:grid-cols-2">
          <div class="space-y-1.5">
            <Label for="cm-assignee" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Исполнитель') }} </Label>
            <Select
              :model-value="form.assigneeId != null ? String(form.assigneeId) : NO_ASSIGNEE"
              :disabled="busy"
              @update:model-value="onAssigneeSelect"
            >
              <SelectTrigger id="cm-assignee" class="w-full min-w-0" :aria-label="t('Исполнитель')">
                <SelectValue :placeholder="t('выберите исполнителя')" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem :value="NO_ASSIGNEE">{{ t('выберите исполнителя') }}</SelectItem>
                <SelectItem v-for="u in users" :key="u.id" :value="String(u.id)">{{ u.name }}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div class="space-y-1.5">
            <Label for="cm-due" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Срок') }} </Label>
            <input
              id="cm-due"
              :disabled="busy"
              v-model="form.dueDate"
              type="date"
              class="h-9 w-full min-w-0 rounded-lg border border-control bg-surface-card px-2 text-sm"
            />
          </div>
        </div>
        <p v-if="isTask && !taskFieldsValid" class="text-xs text-destructive"> {{ t('У задачи обязательны исполнитель и срок.') }} </p>

        <!-- Сумма (deal/contract) и № договора (только contract) -->
        <div v-if="showAmount" class="grid gap-3 sm:grid-cols-2">
          <!-- Сумма -->
          <div class="space-y-1.5">
            <Label for="cm-amount" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Сумма, ₽') }} </Label>
            <Input id="cm-amount" v-model="form.amount" :disabled="busy" type="text" inputmode="decimal" placeholder="1 234,50" />
          </div>

          <!-- № договора (только contract) -->
          <div v-if="isContract" class="space-y-1.5">
            <Label for="cm-number" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('№ договора') }} </Label>
            <Input id="cm-number" v-model="form.number" :disabled="busy" :placeholder="t('Например: 2026-014')" />
          </div>
        </div>

        <!-- Перенос вложений -->
        <label
          v-if="attachmentCount > 0"
          class="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border px-3 py-2.5 transition-colors hover:bg-row-hover"
        >
          <Checkbox
            :disabled="busy"
            :model-value="form.copyAttachments"
            @update:model-value="form.copyAttachments = $event === true"
          />
          <span class="flex items-center gap-1.5 text-sm">
            <Paperclip class="size-4 text-muted-foreground" /> {{ t('Перенести вложения (') }}{{ attachmentCount }})
          </span>
        </label>
      </div>

      <DialogFooter>
        <Button variant="outline" :disabled="busy" @click="close">{{ t('Отмена') }}</Button>
        <Button :disabled="!canSubmit" @click="submit">
          <Loader2 v-if="busy" class="size-4 animate-spin" />
          <Code2 v-else-if="isDevTask" class="size-4" />
          <ListTodo v-else-if="isTask" class="size-4" />
          <FileText v-else-if="isContract" class="size-4" />
          <TrendingUp v-else class="size-4" />
          {{ submitLabel }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
