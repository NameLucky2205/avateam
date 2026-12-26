<script setup lang="ts">
// Интерактивные мини-экраны для коммуникаций, продаж, договоров и финансов:
// mail, tickets, crm, documents, finance.

import { onUnmounted, ref, watch } from 'vue';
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
import type { HelpDemoId } from '../help-parser';
import HelpDemoShell, { type DemoEvent, type DemoEventTone } from './HelpDemoShell.vue';

const props = defineProps<{ demoId: Extract<HelpDemoId, 'mail' | 'tickets' | 'crm' | 'documents' | 'finance'> }>();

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
  pushEvent('Исходящие · 30с', 'info', 'Письмо поставлено в отложенную отправку', 'Оно ждёт 30 секунд в «Исходящих» — получатель его ещё не видит.', 'Нажмите «Отменить отправку»');
  outboxTimer = setInterval(() => {
    holdSec.value -= 1;
    if (holdSec.value <= 0) {
      clearOutboxTimer();
      mailState.value = 'sent';
      pushEvent('Отправлено', 'success', 'Письмо доставлено клиенту ООО «СеверТех Сервис»', 'Копия сохранена в папке «Отправленные» и в ленте контрагента.');
    }
  }, 1000);
}
function cancelOutboxDemo(): void {
  clearOutboxTimer();
  mailState.value = 'draft';
  pushEvent('Отмена отправки', 'warning', 'Отправка остановлена — письмо вернулось в «Черновики»', 'Получателю ничего не ушло, можно поправить текст или добавить файл.');
}
function putOnShelf(): void {
  mailShelf.value = 'Договоры';
  pushEvent('Полка', 'info', 'Цепочка помещена на полку «Договоры»', 'Личные полки сохраняются сразу и помогают сортировать письма без удаления из Входящих.');
}
function createTaskFromMail(): void {
  taskCreatedFromMail.value = true;
  pushEvent('Связка с задачей', 'success', 'Создана задача ЗАД-429 из письма', 'Вся переписка и вложения автоматически прикреплены к карточке задачи.');
}

// ── 6. tickets: очередь, SLA, ответ клиенту vs внутренняя заметка ──
const ticketTaken = ref(false);
type ReplyMode = 'client' | 'internal';
const replyMode = ref<ReplyMode>('client');
const REPLY_MODE_OPTS: readonly SegmentedOption<ReplyMode>[] = [
  { value: 'client', label: 'Ответ клиенту (Telegram)' },
  { value: 'internal', label: 'Внутренняя заметка' },
];
const replyText = ref('');

function takeTicket(): void {
  ticketTaken.value = true;
  pushEvent('SLA зафиксирован', 'success', 'Заявка ОБР-812 взята в работу (реакция 4 мин)', 'Таймер первой реакции остановлен, заявка закреплена за вами и ушла из общей очереди.');
}
function insertKbSnippet(): void {
  replyText.value = 'Перезапустили синхронизацию — проверьте, пожалуйста, поступление счёта в 1С.';
  pushEvent('База знаний', 'info', 'Вставлен готовый ответ из Базы знаний поддержки', 'Текст подставлен в поле ответа, перед отправкой его можно дополнить.');
}
function sendTicketReply(): void {
  const isInternal = replyMode.value === 'internal';
  const text = replyText.value.trim() || (isInternal ? 'Проверьте статус договора у юриста' : 'Приняли в работу, вернёмся с ответом в течение часа.');
  replyText.value = '';
  if (isInternal) {
    pushEvent('Только команда', 'warning', 'Сохранена внутренняя заметка', `«${text}» — видна только сотрудникам внутри карточки, клиенту в Telegram НЕ отправлена.`);
  } else {
    pushEvent('Отправлено в Telegram', 'success', 'Ответ доставлен клиенту в тот же канал', `«${text}» — сообщение ушло в чат Telegram клиента и зафиксировано в ленте.`);
  }
}

// ── 7. crm: DaData ИНН + воронка сделок ──
const innFilled = ref(false);
type DealStage = 'Переговоры' | 'Договор' | 'Оплата';
const dealStage = ref<DealStage>('Переговоры');
const STAGE_OPTS: readonly SegmentedOption<DealStage>[] = [
  { value: 'Переговоры', label: 'Переговоры' },
  { value: 'Договор', label: 'Договор' },
  { value: 'Оплата', label: 'Оплата' },
];

function fillByInn(): void {
  innFilled.value = true;
  pushEvent('DaData + ЕГРЮЛ', 'success', 'Реквизиты заполнены по ИНН 7707083893', 'Автоматически подставлены КПП, ОГРН, юр. адрес, руководитель и проверка «Действующая организация».');
}
function changeStage(next: DealStage): void {
  dealStage.value = next;
  pushEvent('Воронка продаж', 'info', `Сделка СД-309 переведена на этап «${next}»`, 'Пересчитаны прогноз продаж и сумма этапа в отчёте «Воронка».');
}

// ── 8. documents: генерация договора Word и сверка версий ──
type DocTpl = 'supply' | 'nda';
const docTpl = ref<DocTpl>('supply');
const DOC_TPL_OPTS: readonly SegmentedOption<DocTpl>[] = [
  { value: 'supply', label: 'Договор поставки' },
  { value: 'nda', label: 'NDA (конфиденциальность)' },
];
const docGenerated = ref(false);
const diffShown = ref(false);

function generateContract(): void {
  docGenerated.value = true;
  diffShown.value = false;
  const name = docTpl.value === 'supply' ? 'ДГ-2026-0421 (Поставка)' : 'NDA-2026-0088';
  pushEvent('Реестр договоров', 'success', `Сформирован ${name} по шаблону Word`, 'Присвоен сквозной номер, подставлены реквизиты контрагента и сохранена версия v1.');
}
function compareTemplate(): void {
  diffShown.value = true;
  pushEvent('Сверка правок', 'warning', 'Найдено 1 изменение контрагента в пункте 4.2', 'Оригинал v1 сохранён в истории; отличия версии v2 подсвечены для юриста.');
}

// ── 9. finance: план-факт и дебиторка ──
type FinTab = 'planfact' | 'debts';
const finTab = ref<FinTab>('planfact');
const FIN_TAB_OPTS: readonly SegmentedOption<FinTab>[] = [
  { value: 'planfact', label: 'План-Факт' },
  { value: 'debts', label: 'Дебиторка', badge: 2 },
];
const paidDebt = ref(false);

function syncPlanfact(): void {
  pushEvent('ПланФакт / 1С', 'info', 'Загружен свежий снимок проводок', 'Обновлён только локальный снимок внутри Team ERP — данные во внешней системе не меняются.');
}
function markInvoicePaid(): void {
  paidDebt.value = true;
  pushEvent('Оплата учтена', 'success', 'Счёт СЧ-902 (185 400 ₽) отмечен оплаченным', 'Дебиторская задолженность контрагента уменьшилась, статус обновился в связанной сделке.');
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
  dealStage.value = 'Переговоры';
  docTpl.value = 'supply';
  docGenerated.value = false;
  diffShown.value = false;
  finTab.value = 'planfact';
  paidDebt.value = false;
}
watch(() => props.demoId, resetDemo);
</script>

<template>
  <!-- 5. mail -->
  <HelpDemoShell
    v-if="demoId === 'mail'"
    title="Почта: отложенная отправка 30 с, полки и задача из письма"
    subtitle="Нажмите «Отправить» и попробуйте успеть отменить отправку, пока тикает таймер"
    icon="mail"
    hint="Нажмите «Отправить письмо», «На полку» или «Создать задачу» — увидите реакцию системы."
    :events="events"
    @reset="resetDemo"
  >
    <div class="rounded-lg border border-border bg-surface-card p-3 text-xs space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p class="font-semibold text-foreground">Re: КП и спецификация по поставке Team ERP</p>
          <p class="text-[11px] text-muted-foreground">Кому: procurement@example.com</p>
        </div>
        <div class="flex items-center gap-1.5">
          <Badge v-if="mailShelf" variant="soft-info" class="text-[10px]">Полка: {{ mailShelf }}</Badge>
          <Badge :variant="mailState === 'sent' ? 'soft-success' : mailState === 'outbox' ? 'soft-warning' : 'outline'" class="text-[10px]">
            {{ mailState === 'sent' ? 'Отправлено' : mailState === 'outbox' ? `Исходящие (${holdSec} с)` : 'Черновик' }}
          </Badge>
        </div>
      </div>

      <Banner v-if="mailState === 'outbox'" tone="warning" :title="`Отправка через ${holdSec} сек.`">
        Письмо ещё в «Исходящих» — можно остановить и поправить.
        <template #actions>
          <Button type="button" variant="destructive-soft" size="xs" @click="cancelOutboxDemo">
            Отменить отправку
          </Button>
        </template>
      </Banner>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <ButtonGroup aria-label="Действия с письмом">
          <Button type="button" variant="outline" size="xs" :selected="mailShelf !== null" @click="putOnShelf">
            <Archive class="size-3.5" /> На полку «Договоры»
          </Button>
          <Button type="button" variant="outline" size="xs" :selected="taskCreatedFromMail" @click="createTaskFromMail">
            <Plus class="size-3.5" /> {{ taskCreatedFromMail ? 'Задача ЗАД-429 ✓' : 'Создать задачу' }}
          </Button>
        </ButtonGroup>

        <Button
          type="button"
          variant="default"
          size="xs"
          :disabled="mailState !== 'draft'"
          @click="sendMailDemo"
        >
          <Send class="size-3.5" /> Отправить письмо
        </Button>
      </div>
    </div>
  </HelpDemoShell>

  <!-- 6. tickets -->
  <HelpDemoShell
    v-else-if="demoId === 'tickets'"
    title="Обращение ОБР-812: очередь SLA, ответ в Telegram и внутренняя заметка"
    subtitle="Возьмите заявку в работу, переключите режим ответа и проверьте, что уйдёт клиенту"
    icon="life-buoy"
    hint="Нажмите «Взять в работу», затем сравните отправку «Ответ клиенту» и «Внутренняя заметка»."
    :events="events"
    @reset="resetDemo"
  >
    <div class="rounded-lg border border-border bg-surface-card p-3 text-xs space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="space-y-0.5">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-semibold text-foreground">ОБР-812 · Не выгружается счёт в 1С</span>
            <Badge variant="soft-info" class="text-[10px]">Telegram</Badge>
            <Badge :variant="ticketTaken ? 'soft-success' : 'soft-warning'" class="text-[10px]">
              {{ ticketTaken ? 'В работе · SLA ОК' : 'Очередь · SLA 12 мин' }}
            </Badge>
          </div>
          <p class="text-[11px] text-muted-foreground">Клиент: ООО «СеверТех Сервис» (Приоритетный — есть договор)</p>
        </div>
        <Button type="button" :variant="ticketTaken ? 'outline' : 'default'" size="xs" :disabled="ticketTaken" @click="takeTicket">
          {{ ticketTaken ? 'Взято вами ✓' : 'Взять в работу' }}
        </Button>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl v-model="replyMode" :options="REPLY_MODE_OPTS" mode="tab" size="xs" aria-label="Режим комментария" />
        <Button type="button" variant="outline" size="xs" @click="insertKbSnippet">
          <Sparkles class="size-3.5" /> Вставить из Базы знаний
        </Button>
      </div>

      <div
        class="flex flex-wrap items-center gap-2 rounded-lg border p-2"
        :class="replyMode === 'internal' ? 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]/50' : 'border-border bg-background'"
      >
        <Input
          v-model="replyText"
          :placeholder="replyMode === 'internal' ? 'Служебная заметка для коллег (клиент не увидит)…' : 'Ответ клиенту — уйдёт прямо в Telegram…'"
          aria-label="Текст ответа"
          class="h-7 min-w-[12rem] flex-1 border-0 bg-transparent px-1 text-xs shadow-none"
        />
        <Button type="button" :variant="replyMode === 'internal' ? 'secondary' : 'default'" size="xs" @click="sendTicketReply">
          <Send class="size-3.5" />
          {{ replyMode === 'internal' ? 'Сохранить заметку' : 'Отправить клиенту' }}
        </Button>
      </div>
    </div>
  </HelpDemoShell>

  <!-- 7. crm -->
  <HelpDemoShell
    v-else-if="demoId === 'crm'"
    title="Карточка контрагента: автозаполнение DaData и этапы сделки"
    subtitle="Проверьте заполнение по ИНН и движение сделки по воронке"
    icon="sales"
    hint="Нажмите «Заполнить по ИНН» или переключите этап сделки — увидите, какие поля и отчёты обновятся."
    :events="events"
    @reset="resetDemo"
  >
    <div class="grid gap-2.5 sm:grid-cols-2">
      <div class="space-y-2 rounded-lg border border-border bg-surface-card p-3 text-xs">
        <div class="flex items-center justify-between gap-2">
          <span class="font-semibold text-foreground">Контрагент · ИНН 7707083893</span>
          <Badge v-if="innFilled" variant="soft-success" class="text-[10px]">ЕГРЮЛ: Действует</Badge>
        </div>
        <p class="text-[11px] text-muted-foreground">
          {{ innFilled ? 'ПАО «Сбербанк» · КПП 773601001 · ОГРН 1027700132195 · Москва, ул. Вавилова, 19' : 'Поля реквизитов пусты — нажмите кнопку для автозаполнения через DaData.' }}
        </p>
        <Button type="button" :variant="innFilled ? 'outline' : 'default'" size="xs" @click="fillByInn">
          <Sparkles class="size-3.5" /> {{ innFilled ? 'Реквизиты обновлены ✓' : 'Заполнить по ИНН' }}
        </Button>
      </div>

      <div class="space-y-2 rounded-lg border border-border bg-surface-card p-3 text-xs">
        <div class="flex items-center justify-between">
          <span class="font-semibold text-foreground">Сделка СД-309 · 1 420 000 ₽</span>
          <Badge variant="soft-info" class="text-[10px]">{{ dealStage }}</Badge>
        </div>
        <SegmentedControl :model-value="dealStage" :options="STAGE_OPTS" mode="radio" size="xs" aria-label="Этап сделки" @update:model-value="changeStage" />
      </div>
    </div>
  </HelpDemoShell>

  <!-- 8. documents -->
  <HelpDemoShell
    v-else-if="demoId === 'documents'"
    title="Договоры: генерация по шаблону Word и сверка правок"
    subtitle="Сформируйте договор из шаблона, затем сверьте правки контрагента с оригиналом"
    icon="docs"
    hint="Сначала нажмите «Сгенерировать договор», затем — «Сверить с шаблоном»."
    :events="events"
    @reset="resetDemo"
  >
    <div class="space-y-2.5 rounded-lg border border-border bg-surface-card p-3 text-xs">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl v-model="docTpl" :options="DOC_TPL_OPTS" mode="radio" size="xs" aria-label="Шаблон договора" />
        <div class="flex flex-wrap items-center gap-1.5">
          <Button type="button" variant="default" size="xs" @click="generateContract">
            <FileText class="size-3.5" /> Сгенерировать договор
          </Button>
          <Button type="button" variant="outline" size="xs" :disabled="!docGenerated" @click="compareTemplate">
            <Copy class="size-3.5" /> Сверить с шаблоном
          </Button>
        </div>
      </div>

      <div v-if="docGenerated" class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-surface-subtle/50 px-2.5 py-2">
        <span class="font-medium text-foreground">
          {{ docTpl === 'supply' ? 'ДГ-2026-0421_Поставка.docx' : 'NDA-2026-0088.docx' }}
        </span>
        <div class="flex items-center gap-1.5">
          <Badge variant="outline" class="text-[10px]">v1 (шаблон)</Badge>
          <Badge v-if="diffShown" variant="soft-warning" class="text-[10px]">v2 (правки клиента)</Badge>
        </div>
      </div>

      <Banner v-if="diffShown" tone="warning" title="Отличие в п. 4.2 (срок оплаты)">
        Шаблон: <strong>5 рабочих дней</strong> → Версия клиента v2: <strong>30 календарных дней</strong>.
      </Banner>
    </div>
  </HelpDemoShell>

  <!-- 9. finance -->
  <HelpDemoShell
    v-else
    title="Финансовый контур: План-Факт и дебиторская задолженность"
    subtitle="Переключите вкладки, обновите снимок ПланФакта или отметьте поступление по счёту"
    icon="wallet"
    hint="Нажмите «Загрузить из ПланФакта» или перейдите в «Дебиторку» и отметьте оплату счёта."
    :events="events"
    @reset="resetDemo"
  >
    <Toolbar variant="default" aria-label="Панель финансов">
      <ToolbarGroup>
        <SegmentedControl v-model="finTab" :options="FIN_TAB_OPTS" mode="tab" size="xs" aria-label="Вкладки финансов" />
      </ToolbarGroup>
      <ToolbarGroup align="end">
        <Button type="button" variant="outline" size="xs" @click="syncPlanfact">
          <RefreshCw class="size-3.5" /> Загрузить из ПланФакта
        </Button>
      </ToolbarGroup>
    </Toolbar>

    <div v-if="finTab === 'planfact'" class="grid gap-2 sm:grid-cols-3 text-xs">
      <div class="rounded-lg border border-border bg-surface-card p-2.5">
        <p class="text-[11px] text-muted-foreground">Поступления (План)</p>
        <p class="mt-0.5 text-sm font-semibold tabular-nums text-foreground">6 200 000 ₽</p>
      </div>
      <div class="rounded-lg border border-border bg-surface-card p-2.5">
        <p class="text-[11px] text-muted-foreground">Поступления (Факт)</p>
        <p class="mt-0.5 text-sm font-semibold tabular-nums text-foreground">{{ paidDebt ? '5 635 400 ₽' : '5 450 000 ₽' }}</p>
      </div>
      <div class="rounded-lg border border-border bg-surface-card p-2.5">
        <p class="text-[11px] text-muted-foreground">Дебиторка</p>
        <p class="mt-0.5 text-sm font-semibold tabular-nums text-foreground">{{ paidDebt ? '564 600 ₽' : '750 000 ₽' }}</p>
      </div>
    </div>

    <div v-else class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-card p-3 text-xs">
      <div>
        <p class="font-semibold text-foreground">СЧ-902 · ГК «СеверЭнерго» · 185 400 ₽</p>
        <p class="text-[11px] text-muted-foreground">{{ paidDebt ? 'Оплата подтверждена выпиской 1С' : 'Просрочка 14 дней · привязан к сделке СД-309' }}</p>
      </div>
      <Button type="button" :variant="paidDebt ? 'outline' : 'default'" size="xs" :disabled="paidDebt" @click="markInvoicePaid">
        <Check class="size-3.5" /> {{ paidDebt ? 'Оплачен ✓' : 'Отметить оплату' }}
      </Button>
    </div>
  </HelpDemoShell>
</template>
