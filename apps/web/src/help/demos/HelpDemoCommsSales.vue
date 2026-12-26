<script setup lang="ts">
// Интерактивные мини-экраны для коммуникаций, продаж, договоров и финансов:
// mail, tickets, crm, documents, finance.

import { computed, onUnmounted, ref, watch } from 'vue';
import { getLocale } from '@avateam/shared';
import {
  Archive, Check, Copy, FileText, Plus, RefreshCw, Send, Sparkles,
} from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Input } from '@/components/ui/input';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Toolbar, ToolbarGroup } from '@/components/ui/toolbar';
import { bi } from '../help-i18n';
import type { HelpDemoId } from '../help-parser';
import HelpDemoShell, { type DemoEvent, type DemoEventTone } from './HelpDemoShell.vue';

const props = defineProps<{ demoId: Extract<HelpDemoId, 'mail' | 'tickets' | 'crm' | 'documents' | 'finance'> }>();

const locale = computed(() => getLocale());
const L = <T>(ru: T, en: T): T => bi(ru, en, locale.value);

const events = ref<DemoEvent[]>([]);
let seq = 0;
function pushEvent(badge: string, tone: DemoEventTone, title: string, detail: string, undo?: string): void {
  events.value = [{ id: ++seq, badge, tone, title, detail, undo }, ...events.value].slice(0, 6);
}

// ── 5. mail: 30-секундная отложенная отправка, полка, задача из письма ──
const mailState = ref<'draft' | 'outbox' | 'sent'>('draft');
const holdSec = ref(30);
const mailShelf = ref<string | null>(null);
const taskCreatedFromMail = ref(false);
let outboxTimer: ReturnType<typeof setInterval> | null = null;

function clearOutboxTimer(): void {
  if (outboxTimer) {
    clearInterval(outboxTimer);
    outboxTimer = null;
  }
}
onUnmounted(() => clearOutboxTimer());

function sendMailDemo(): void {
  clearOutboxTimer();
  mailState.value = 'outbox';
  holdSec.value = 30;
  pushEvent(
    L('Исходящие · 30с', 'Outbox · 30s'),
    'info',
    L('Письмо поставлено в отложенную отправку', 'Message queued for delayed send'),
    L(
      'Оно ждёт 30 секунд в «Исходящих» — получатель его ещё не видит.',
      'It waits 30 seconds in Outbox — the recipient has not received it yet.',
    ),
    L('Нажмите «Отменить отправку»', 'Click "Cancel Send"'),
  );
  outboxTimer = setInterval(() => {
    holdSec.value -= 1;
    if (holdSec.value <= 0) {
      clearOutboxTimer();
      mailState.value = 'sent';
      pushEvent(
        L('Отправлено', 'Sent'),
        'success',
        L('Письмо доставлено клиенту ООО «СеверТех Сервис»', 'Email delivered to NorthTech Services LLC'),
        L(
          'Копия сохранена в папке «Отправленные» и в ленте контрагента.',
          'A copy is saved in Sent and on the Company timeline.',
        ),
      );
    }
  }, 1000);
}
function cancelOutboxDemo(): void {
  clearOutboxTimer();
  mailState.value = 'draft';
  pushEvent(
    L('Отмена отправки', 'Send Cancelled'),
    'warning',
    L('Отправка остановлена — письмо вернулось в «Черновики»', 'Delivery stopped — email returned to Drafts'),
    L(
      'Получателю ничего не ушло, можно поправить текст или добавить файл.',
      'Nothing was sent to the recipient; you can revise the text or add an attachment.',
    ),
  );
}
function putOnShelf(): void {
  const shelfName = L('Договоры', 'Contracts');
  mailShelf.value = shelfName;
  pushEvent(
    L('Полка', 'Shelf'),
    'info',
    L(`Цепочка помещена на полку «${shelfName}»`, `Thread filed onto "${shelfName}" shelf`),
    L(
      'Личные полки сохраняются сразу и помогают сортировать письма без удаления из Входящих.',
      'Personal shelves save immediately and organize emails without removing them from Inbox.',
    ),
  );
}
function createTaskFromMail(): void {
  taskCreatedFromMail.value = true;
  pushEvent(
    L('Связка с задачей', 'Task Link'),
    'success',
    L('Создана задача ЗАД-429 из письма', 'Created task TSK-429 from email'),
    L(
      'Вся переписка и вложения автоматически прикреплены к карточке задачи.',
      'The entire thread and attachments are linked to the task card automatically.',
    ),
  );
}

// ── 6. tickets: очередь, SLA, ответ клиенту vs внутренняя заметка ──
const ticketTaken = ref(false);
type ReplyMode = 'client' | 'internal';
const replyMode = ref<ReplyMode>('client');
const replyModeOpts = computed<readonly SegmentedOption<ReplyMode>[]>(() => [
  { value: 'client', label: L('Ответ клиенту (Telegram)', 'Reply to Customer (Telegram)') },
  { value: 'internal', label: L('Внутренняя заметка', 'Internal Note') },
]);
const replyText = ref('');

function takeTicket(): void {
  ticketTaken.value = true;
  pushEvent(
    L('SLA зафиксирован', 'SLA Logged'),
    'success',
    L('Заявка ОБР-812 взята в работу (реакция 4 мин)', 'Ticket TKT-812 taken in work (4 min response)'),
    L(
      'Таймер первой реакции остановлен, заявка закреплена за вами и ушла из общей очереди.',
      'First-response SLA timer stopped; the ticket is assigned to you and removed from the shared queue.',
    ),
  );
}
function insertKbSnippet(): void {
  replyText.value = L(
    'Перезапустили синхронизацию — проверьте, пожалуйста, поступление счёта в 1С.',
    'We restarted the sync — please check whether the invoice now appears in 1C.',
  );
  pushEvent(
    L('База знаний', 'Knowledge Base'),
    'info',
    L('Вставлен готовый ответ из Базы знаний поддержки', 'Inserted canned reply from Support Knowledge Base'),
    L(
      'Текст подставлен в поле ответа, перед отправкой его можно дополнить.',
      'The snippet is placed in the composer and can be customized before sending.',
    ),
  );
}
function sendTicketReply(): void {
  const isInternal = replyMode.value === 'internal';
  const text = replyText.value.trim() || (
    isInternal
      ? L('Проверьте статус договора у юриста', 'Please check the contract status with legal')
      : L('Приняли в работу, вернёмся с ответом в течение часа.', 'We are on it and will follow up within the hour.')
  );
  replyText.value = '';
  if (isInternal) {
    pushEvent(
      L('Только команда', 'Team Only'),
      'warning',
      L('Сохранена внутренняя заметка', 'Internal note saved'),
      L(
        `«${text}» — видна только сотрудникам внутри карточки, клиенту в Telegram НЕ отправлена.`,
        `"${text}" — visible only to staff on the ticket card; NOT sent to the customer in Telegram.`,
      ),
    );
  } else {
    pushEvent(
      L('Отправлено в Telegram', 'Sent to Telegram'),
      'success',
      L('Ответ доставлен клиенту в тот же канал', 'Reply delivered via the original customer channel'),
      L(
        `«${text}» — сообщение ушло в чат Telegram клиента и зафиксировано в ленте.`,
        `"${text}" — sent to the customer's Telegram chat and logged in the ticket timeline.`,
      ),
    );
  }
}

// ── 7. crm: DaData ИНН + воронка сделок ──
const innFilled = ref(false);
type DealStageKey = 'negotiation' | 'contract' | 'payment';
const dealStage = ref<DealStageKey>('negotiation');
const stageOpts = computed<readonly SegmentedOption<DealStageKey>[]>(() => [
  { value: 'negotiation', label: L('Переговоры', 'Negotiation') },
  { value: 'contract', label: L('Договор', 'Contract') },
  { value: 'payment', label: L('Оплата', 'Payment') },
]);

function dealStageLabel(stage: DealStageKey): string {
  if (stage === 'negotiation') return L('Переговоры', 'Negotiation');
  if (stage === 'contract') return L('Договор', 'Contract');
  return L('Оплата', 'Payment');
}

function fillByInn(): void {
  innFilled.value = true;
  pushEvent(
    L('DaData + ЕГРЮЛ', 'DaData + Registry'),
    'success',
    L('Реквизиты заполнены по ИНН 7707083893', 'Company details filled by Tax ID 7707083893'),
    L(
      'Автоматически подставлены КПП, ОГРН, юр. адрес, руководитель и проверка «Действующая организация».',
      'Automatically populated tax codes, registration number, legal address, executive officer, and "Active" registry check.',
    ),
  );
}
function changeStage(next: DealStageKey): void {
  dealStage.value = next;
  const label = dealStageLabel(next);
  pushEvent(
    L('Воронка продаж', 'Sales Pipeline'),
    'info',
    L(`Сделка СД-309 переведена на этап «${label}»`, `Deal DL-309 moved to "${label}"`),
    L(
      'Пересчитаны прогноз продаж и сумма этапа в отчёте «Воронка».',
      'Sales forecast and stage totals updated in the Pipeline Funnel report.',
    ),
  );
}

// ── 8. documents: генерация договора Word и сверка версий ──
type DocTpl = 'supply' | 'nda';
const docTpl = ref<DocTpl>('supply');
const docTplOpts = computed<readonly SegmentedOption<DocTpl>[]>(() => [
  { value: 'supply', label: L('Договор поставки', 'Supply Agreement') },
  { value: 'nda', label: L('NDA (конфиденциальность)', 'NDA (Non-Disclosure)') },
]);
const docGenerated = ref(false);
const diffShown = ref(false);

function generateContract(): void {
  docGenerated.value = true;
  diffShown.value = false;
  const name = docTpl.value === 'supply'
    ? L('ДГ-2026-0421 (Поставка)', 'CON-2026-0421 (Supply)')
    : 'NDA-2026-0088';
  pushEvent(
    L('Реестр договоров', 'Contract Registry'),
    'success',
    L(`Сформирован ${name} по шаблону Word`, `Generated ${name} from Word template`),
    L(
      'Присвоен сквозной номер, подставлены реквизиты контрагента и сохранена версия v1.',
      'Assigned sequential number, filled Company legal details, and saved version v1.',
    ),
  );
}
function compareTemplate(): void {
  diffShown.value = true;
  pushEvent(
    L('Сверка правок', 'Template Diff'),
    'warning',
    L('Найдено 1 изменение контрагента в пункте 4.2', 'Found 1 counterparty edit in Section 4.2'),
    L(
      'Оригинал v1 сохранён в истории; отличия версии v2 подсвечены для юриста.',
      'Original v1 is preserved in version history; v2 changes are highlighted for legal review.',
    ),
  );
}

// ── 9. finance: план-факт и дебиторка ──
type FinTab = 'planfact' | 'debts';
const finTab = ref<FinTab>('planfact');
const finTabOpts = computed<readonly SegmentedOption<FinTab>[]>(() => [
  { value: 'planfact', label: L('План-Факт', 'Plan vs. Actual') },
  { value: 'debts', label: L('Дебиторка', 'Receivables'), badge: 2 },
]);
const paidDebt = ref(false);

function syncPlanfact(): void {
  pushEvent(
    L('ПланФакт / 1С', 'PlanFact / 1C'),
    'info',
    L('Загружен свежий снимок проводок', 'Loaded latest ledger snapshot'),
    L(
      'Обновлён только локальный снимок внутри Team ERP — данные во внешней системе не меняются.',
      'Updated only the local snapshot inside AVATEAM — source data in the external system is untouched.',
    ),
  );
}
function markInvoicePaid(): void {
  paidDebt.value = true;
  pushEvent(
    L('Оплата учтена', 'Payment Logged'),
    'success',
    L('Счёт СЧ-902 (185 400 ₽) отмечен оплаченным', 'Invoice INV-902 ($1,854) marked as paid'),
    L(
      'Дебиторская задолженность контрагента уменьшилась, статус обновился в связанной сделке.',
      'Company receivables decreased and payment status updated on the linked Deal.',
    ),
  );
}

function resetDemo(): void {
  events.value = [];
  clearOutboxTimer();
  mailState.value = 'draft';
  holdSec.value = 30;
  mailShelf.value = null;
  taskCreatedFromMail.value = false;
  ticketTaken.value = false;
  replyMode.value = 'client';
  replyText.value = '';
  innFilled.value = false;
  dealStage.value = 'negotiation';
  docTpl.value = 'supply';
  docGenerated.value = false;
  diffShown.value = false;
  finTab.value = 'planfact';
  paidDebt.value = false;
}
watch(() => props.demoId, resetDemo);
watch(locale, resetDemo);
</script>

<template>
  <!-- 5. mail -->
  <HelpDemoShell
    v-if="demoId === 'mail'"
    :title="L('Почта: отложенная отправка 30 с, полки и задача из письма', 'Mail: 30s Undo Send, Shelves & Create Task')"
    :subtitle="L('Нажмите «Отправить» и попробуйте успеть отменить отправку, пока тикает таймер', 'Click “Send Email” and try cancelling while the countdown runs')"
    icon="mail"
    :hint="L('Нажмите «Отправить письмо», «На полку» или «Создать задачу» — увидите реакцию системы.', 'Click “Send Email”, “Move to Shelf”, or “Create Task” to see how the system reacts.')"
    :events="events"
    @reset="resetDemo"
  >
    <div class="rounded-lg border border-border bg-surface-card p-3 text-xs space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p class="font-semibold text-foreground">{{ L('Re: КП и спецификация по поставке Team ERP', 'Re: Proposal & Specification for AVATEAM Rollout') }}</p>
          <p class="text-[11px] text-muted-foreground">{{ L('Кому: procurement@example.com', 'To: procurement@example.com') }}</p>
        </div>
        <div class="flex items-center gap-1.5">
          <Badge v-if="mailShelf" variant="soft-info" class="text-[10px]">{{ L(`Полка: ${mailShelf}`, `Shelf: ${mailShelf}`) }}</Badge>
          <Badge :variant="mailState === 'sent' ? 'soft-success' : mailState === 'outbox' ? 'soft-warning' : 'outline'" class="text-[10px]">
            {{ mailState === 'sent'
              ? L('Отправлено', 'Sent')
              : mailState === 'outbox'
                ? L(`Исходящие (${holdSec} с)`, `Outbox (${holdSec}s)`)
                : L('Черновик', 'Draft') }}
          </Badge>
        </div>
      </div>

      <Banner v-if="mailState === 'outbox'" tone="warning" :title="L(`Отправка через ${holdSec} сек.`, `Sending in ${holdSec}s`)">
        {{ L('Письмо ещё в «Исходящих» — можно остановить и поправить.', 'The email is still in Outbox — you can stop and edit it.') }}
        <template #actions>
          <Button type="button" variant="destructive-soft" size="xs" @click="cancelOutboxDemo">
            {{ L('Отменить отправку', 'Cancel Send') }}
          </Button>
        </template>
      </Banner>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <ButtonGroup :aria-label="L('Действия с письмом', 'Email actions')">
          <Button type="button" variant="outline" size="xs" :selected="mailShelf !== null" @click="putOnShelf">
            <Archive class="size-3.5" /> {{ L('На полку «Договоры»', 'Move to "Contracts" Shelf') }}
          </Button>
          <Button type="button" variant="outline" size="xs" :selected="taskCreatedFromMail" @click="createTaskFromMail">
            <Plus class="size-3.5" /> {{ taskCreatedFromMail ? L('Задача ЗАД-429 ✓', 'Task TSK-429 ✓') : L('Создать задачу', 'Create Task') }}
          </Button>
        </ButtonGroup>

        <Button
          type="button"
          variant="default"
          size="xs"
          :disabled="mailState !== 'draft'"
          @click="sendMailDemo"
        >
          <Send class="size-3.5" /> {{ L('Отправить письмо', 'Send Email') }}
        </Button>
      </div>
    </div>
  </HelpDemoShell>

  <!-- 6. tickets -->
  <HelpDemoShell
    v-else-if="demoId === 'tickets'"
    :title="L('Обращение ОБР-812: очередь SLA, ответ в Telegram и внутренняя заметка', 'Ticket TKT-812: SLA Queue, Telegram Reply & Internal Note')"
    :subtitle="L('Возьмите заявку в работу, переключите режим ответа и проверьте, что уйдёт клиенту', 'Take the ticket in work, switch reply modes, and see what reaches the customer')"
    icon="life-buoy"
    :hint="L('Нажмите «Взять в работу», затем сравните отправку «Ответ клиенту» и «Внутренняя заметка».', 'Click “Take in Work”, then compare sending a Customer Reply vs. an Internal Note.')"
    :events="events"
    @reset="resetDemo"
  >
    <div class="rounded-lg border border-border bg-surface-card p-3 text-xs space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="space-y-0.5">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-semibold text-foreground">{{ L('ОБР-812 · Не выгружается счёт в 1С', 'TKT-812 · Invoice fails to sync with 1C') }}</span>
            <Badge variant="soft-info" class="text-[10px]">Telegram</Badge>
            <Badge :variant="ticketTaken ? 'soft-success' : 'soft-warning'" class="text-[10px]">
              {{ ticketTaken ? L('В работе · SLA ОК', 'In Work · SLA OK') : L('Очередь · SLA 12 мин', 'Queue · SLA 12 min') }}
            </Badge>
          </div>
          <p class="text-[11px] text-muted-foreground">{{ L('Клиент: ООО «СеверТех Сервис» (Приоритетный — есть договор)', 'Customer: NorthTech Services LLC (Priority — active contract)') }}</p>
        </div>
        <Button type="button" :variant="ticketTaken ? 'outline' : 'default'" size="xs" :disabled="ticketTaken" @click="takeTicket">
          {{ ticketTaken ? L('Взято вами ✓', 'Assigned to you ✓') : L('Взять в работу', 'Take in Work') }}
        </Button>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl v-model="replyMode" :options="replyModeOpts" mode="tab" size="xs" :aria-label="L('Режим комментария', 'Reply mode')" />
        <Button type="button" variant="outline" size="xs" @click="insertKbSnippet">
          <Sparkles class="size-3.5" /> {{ L('Вставить из Базы знаний', 'Insert from Knowledge Base') }}
        </Button>
      </div>

      <div
        class="flex flex-wrap items-center gap-2 rounded-lg border p-2"
        :class="replyMode === 'internal' ? 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]/50' : 'border-border bg-background'"
      >
        <Input
          v-model="replyText"
          :placeholder="replyMode === 'internal'
            ? L('Служебная заметка для коллег (клиент не увидит)…', 'Internal note for teammates (hidden from customer)…')
            : L('Ответ клиенту — уйдёт прямо в Telegram…', 'Reply to customer — delivered directly to Telegram…')"
          :aria-label="L('Текст ответа', 'Reply text')"
          class="h-7 min-w-[12rem] flex-1 border-0 bg-transparent px-1 text-xs shadow-none"
        />
        <Button type="button" :variant="replyMode === 'internal' ? 'secondary' : 'default'" size="xs" @click="sendTicketReply">
          <Send class="size-3.5" />
          {{ replyMode === 'internal' ? L('Сохранить заметку', 'Save Note') : L('Отправить клиенту', 'Send to Customer') }}
        </Button>
      </div>
    </div>
  </HelpDemoShell>

  <!-- 7. crm -->
  <HelpDemoShell
    v-else-if="demoId === 'crm'"
    :title="L('Карточка контрагента: автозаполнение DaData и этапы сделки', 'Company Card: DaData Auto-Fill & Deal Pipeline')"
    :subtitle="L('Проверьте заполнение по ИНН и движение сделки по воронке', 'Test Tax ID auto-fill and moving a Deal across pipeline stages')"
    icon="sales"
    :hint="L('Нажмите «Заполнить по ИНН» или переключите этап сделки — увидите, какие поля и отчёты обновятся.', 'Click “Fill by Tax ID” or switch the deal stage to see which fields and reports update.')"
    :events="events"
    @reset="resetDemo"
  >
    <div class="grid gap-2.5 sm:grid-cols-2">
      <div class="space-y-2 rounded-lg border border-border bg-surface-card p-3 text-xs">
        <div class="flex items-center justify-between gap-2">
          <span class="font-semibold text-foreground">{{ L('Контрагент · ИНН 7707083893', 'Company · Tax ID 7707083893') }}</span>
          <Badge v-if="innFilled" variant="soft-success" class="text-[10px]">{{ L('ЕГРЮЛ: Действует', 'Registry: Active') }}</Badge>
        </div>
        <p class="text-[11px] text-muted-foreground">
          {{ innFilled
            ? L('ПАО «Сбербанк» · КПП 773601001 · ОГРН 1027700132195 · Москва, ул. Вавилова, 19', 'NorthTech Services LLC · Tax Code 773601001 · Reg. 1027700132195 · Verified Active')
            : L('Поля реквизитов пусты — нажмите кнопку для автозаполнения через DaData.', 'Company legal fields are empty — click below to auto-fill via DaData.') }}
        </p>
        <Button type="button" :variant="innFilled ? 'outline' : 'default'" size="xs" @click="fillByInn">
          <Sparkles class="size-3.5" /> {{ innFilled ? L('Реквизиты обновлены ✓', 'Details populated ✓') : L('Заполнить по ИНН', 'Fill by Tax ID') }}
        </Button>
      </div>

      <div class="space-y-2 rounded-lg border border-border bg-surface-card p-3 text-xs">
        <div class="flex items-center justify-between">
          <span class="font-semibold text-foreground">{{ L('Сделка СД-309 · 1 420 000 ₽', 'Deal DL-309 · $14,200') }}</span>
          <Badge variant="soft-info" class="text-[10px]">{{ dealStageLabel(dealStage) }}</Badge>
        </div>
        <SegmentedControl
          :model-value="dealStage"
          :options="stageOpts"
          mode="radio"
          size="xs"
          :aria-label="L('Этап сделки', 'Deal stage')"
          @update:model-value="changeStage"
        />
      </div>
    </div>
  </HelpDemoShell>

  <!-- 8. documents -->
  <HelpDemoShell
    v-else-if="demoId === 'documents'"
    :title="L('Договоры: генерация по шаблону Word и сверка правок', 'Contracts: Word Template Generation & Redline Diff')"
    :subtitle="L('Сформируйте договор из шаблона, затем сверьте правки контрагента с оригиналом', 'Generate a contract from a template, then compare counterparty edits against the original')"
    icon="docs"
    :hint="L('Сначала нажмите «Сгенерировать договор», затем — «Сверить с шаблоном».', 'Click “Generate Contract” first, then “Compare with Template”.')"
    :events="events"
    @reset="resetDemo"
  >
    <div class="space-y-2.5 rounded-lg border border-border bg-surface-card p-3 text-xs">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl v-model="docTpl" :options="docTplOpts" mode="radio" size="xs" :aria-label="L('Шаблон договора', 'Contract template')" />
        <div class="flex flex-wrap items-center gap-1.5">
          <Button type="button" variant="default" size="xs" @click="generateContract">
            <FileText class="size-3.5" /> {{ L('Сгенерировать договор', 'Generate Contract') }}
          </Button>
          <Button type="button" variant="outline" size="xs" :disabled="!docGenerated" @click="compareTemplate">
            <Copy class="size-3.5" /> {{ L('Сверить с шаблоном', 'Compare with Template') }}
          </Button>
        </div>
      </div>

      <div v-if="docGenerated" class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-surface-subtle/50 px-2.5 py-2">
        <span class="font-medium text-foreground">
          {{ docTpl === 'supply' ? L('ДГ-2026-0421_Поставка.docx', 'CON-2026-0421_Supply.docx') : 'NDA-2026-0088.docx' }}
        </span>
        <div class="flex items-center gap-1.5">
          <Badge variant="outline" class="text-[10px]">{{ L('v1 (шаблон)', 'v1 (template)') }}</Badge>
          <Badge v-if="diffShown" variant="soft-warning" class="text-[10px]">{{ L('v2 (правки клиента)', 'v2 (customer edits)') }}</Badge>
        </div>
      </div>

      <Banner v-if="diffShown" tone="warning" :title="L('Отличие в п. 4.2 (срок оплаты)', 'Difference in Section 4.2 (payment terms)')">
        <template v-if="locale === 'en'">
          Template: <strong>5 business days</strong> → Customer v2: <strong>30 calendar days</strong>.
        </template>
        <template v-else>
          Шаблон: <strong>5 рабочих дней</strong> → Версия клиента v2: <strong>30 календарных дней</strong>.
        </template>
      </Banner>
    </div>
  </HelpDemoShell>

  <!-- 9. finance -->
  <HelpDemoShell
    v-else
    :title="L('Финансовый контур: План-Факт и дебиторская задолженность', 'Finance: Plan vs. Actual & Accounts Receivable')"
    :subtitle="L('Переключите вкладки, обновите снимок ПланФакта или отметьте поступление по счёту', 'Switch tabs, refresh the PlanFact snapshot, or mark an invoice as paid')"
    icon="wallet"
    :hint="L('Нажмите «Загрузить из ПланФакта» или перейдите в «Дебиторку» и отметьте оплату счёта.', 'Click “Load from PlanFact” or switch to “Receivables” and mark the invoice paid.')"
    :events="events"
    @reset="resetDemo"
  >
    <Toolbar variant="default" :aria-label="L('Панель финансов', 'Finance toolbar')">
      <ToolbarGroup>
        <SegmentedControl v-model="finTab" :options="finTabOpts" mode="tab" size="xs" :aria-label="L('Вкладки финансов', 'Finance tabs')" />
      </ToolbarGroup>
      <ToolbarGroup align="end">
        <Button type="button" variant="outline" size="xs" @click="syncPlanfact">
          <RefreshCw class="size-3.5" /> {{ L('Загрузить из ПланФакта', 'Load from PlanFact') }}
        </Button>
      </ToolbarGroup>
    </Toolbar>

    <div v-if="finTab === 'planfact'" class="grid gap-2 sm:grid-cols-3 text-xs">
      <div class="rounded-lg border border-border bg-surface-card p-2.5">
        <p class="text-[11px] text-muted-foreground">{{ L('Поступления (План)', 'Inflows (Plan)') }}</p>
        <p class="mt-0.5 text-sm font-semibold tabular-nums text-foreground">{{ L('6 200 000 ₽', '$62,000') }}</p>
      </div>
      <div class="rounded-lg border border-border bg-surface-card p-2.5">
        <p class="text-[11px] text-muted-foreground">{{ L('Поступления (Факт)', 'Inflows (Actual)') }}</p>
        <p class="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
          {{ paidDebt ? L('5 635 400 ₽', '$56,354') : L('5 450 000 ₽', '$54,500') }}
        </p>
      </div>
      <div class="rounded-lg border border-border bg-surface-card p-2.5">
        <p class="text-[11px] text-muted-foreground">{{ L('Дебиторка', 'Receivables') }}</p>
        <p class="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
          {{ paidDebt ? L('564 600 ₽', '$5,646') : L('750 000 ₽', '$7,500') }}
        </p>
      </div>
    </div>

    <div v-else class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-card p-3 text-xs">
      <div>
        <p class="font-semibold text-foreground">{{ L('СЧ-902 · ГК «СеверЭнерго» · 185 400 ₽', 'INV-902 · Apex Energy Group · $1,854') }}</p>
        <p class="text-[11px] text-muted-foreground">
          {{ paidDebt
            ? L('Оплата подтверждена выпиской 1С', 'Payment confirmed via 1C statement')
            : L('Просрочка 14 дней · привязан к сделке СД-309', '14 days overdue · linked to Deal DL-309') }}
        </p>
      </div>
      <Button type="button" :variant="paidDebt ? 'outline' : 'default'" size="xs" :disabled="paidDebt" @click="markInvoicePaid">
        <Check class="size-3.5" /> {{ paidDebt ? L('Оплачен ✓', 'Paid ✓') : L('Отметить оплату', 'Mark Paid') }}
      </Button>
    </div>
  </HelpDemoShell>
</template>
