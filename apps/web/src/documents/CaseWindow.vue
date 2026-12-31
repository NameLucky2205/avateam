<script setup lang="ts">
/**
 * Окно сделки по макету v4. Слева путь сделки из фактов, «Сейчас нужно», лента
 * переписки, документов и денег и поле ответа; справа «Деньги», «Документы»,
 * «Клиент». Агентов и автонапоминаний здесь нет: только то, что уже есть в ERP и 1С.
 */
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import type { WorkflowCaseDetail } from '@avateam/shared';
import { ArrowLeft, ArrowUpRight, ChevronLeft, ChevronRight } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, type ContactHistory } from '../api';
import { req } from '../http';
import { errorText, fieldText } from './format';
import { localToday } from './home-model';
import { caseFeed, casePath, dayLabel, feedTime, invoiceLines, moneySummary, moneyText, nowItems, paymentLabel, type FeedKind, type NowItem } from './case-view';
import CaseBubble from './CaseBubble.vue';
import CaseMoney from './CaseMoney.vue';
import { intlLocale, t } from '@/i18n';
const CollectionPanel = defineAsyncComponent(() => import('../crm/CollectionPanel.vue'));
import WorkflowDocuments from './WorkflowDocuments.vue';
import WorkflowClient from './WorkflowClient.vue';
import './case.css';

const props = defineProps<{
  detail: WorkflowCaseDetail | null; loading: boolean; error: string;
  context: string; position: number; total: number; timeZone: string;
}>();
const emit = defineEmits<{
  back: []; step: [delta: number]; edit: []; retry: []; refresh: [];
  'open-record': [id: number]; saved: [detail: WorkflowCaseDetail];
  /** В конструктор шаблонов документов: договор без шаблона не собрать. */
  'open-templates': [];
}>();

const today = ref(localToday(new Date(), props.timeZone));
const heading = ref<HTMLElement | null>(null);
const side = ref<'money' | 'docs' | 'client'>('money');
const feedKind = ref<FeedKind | 'all'>('all');
const history = ref<ContactHistory | null>(null);
const historyError = ref('');
const toast = ref('');
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let historyVersion = 0;

defineExpose({ focus: () => void nextTick(() => heading.value?.focus()) });

const path = computed(() => props.detail ? casePath(props.detail, today.value) : []);
const now = computed(() => props.detail ? nowItems(props.detail, today.value) : []);
const needCount = computed(() => now.value.filter(item => item.tone === 'need').length);
const watchCount = computed(() => now.value.length - needCount.value);
/**
 * «Получено» в шапке — тот же расчёт, что в панели «Деньги» (moneySummary):
 * оплата, разнесённая по счетам. Было (M1, аудит 16.10.2026): шапка брала
 * paidAmount, а без него — все поступления по договору; в одном окне стояли
 * разные суммы. Поступления сверх разнесённого показываем рядом отдельно.
 */
const money = computed(() => props.detail ? moneySummary(props.detail, invoiceLines(props.detail, today.value)) : null);
const unallocated = computed(() => props.detail?.record.unallocatedAmount ?? 0);
const owner = computed(() => props.detail?.record.assignees.map(person => person.name).join(', ') || t('не назначен'));

/* ---------------- лента ---------------- */

const timeFormat = computed(() => new Intl.DateTimeFormat(intlLocale(), { hour: '2-digit', minute: '2-digit', timeZone: props.timeZone || undefined }));
const dayFormat = computed(() => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: props.timeZone || undefined }));
const feed = computed(() => props.detail ? caseFeed(props.detail, history.value, {
  time: iso => timeFormat.value.format(new Date(iso)), day: iso => dayFormat.value.format(new Date(iso)),
}) : []);
const FEED_KINDS: Array<[FeedKind | 'all', string]> = [['all', t('Всё')], ['chat', t('Переписка')], ['docs', t('Документы')], ['money', t('Деньги')], ['change', t('Изменения')]];
const feedCount = (kind: FeedKind | 'all') => kind === 'all' ? feed.value.length : feed.value.filter(item => item.kind === kind).length;
const days = computed(() => {
  const groups: Array<{ day: string; label: string; items: typeof feed.value }> = [];
  for (const item of feed.value.filter(entry => feedKind.value === 'all' || entry.kind === feedKind.value)) {
    const last = groups[groups.length - 1];
    if (last?.day === item.day) last.items.push(item);
    else groups.push({ day: item.day, label: dayLabel(item.day, today.value), items: [item] });
  }
  return groups;
});
const BADGE: Record<string, string> = { TG: 'tg', WA: 'wa', MAX: 'mx', '1С': 'c1' };
const initials = (who: string) => who === '1С' || who === 'ERP' ? who : who.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '·';

/** Переписка клиента: по компании и по её людям, без повторов. */
async function loadHistory(): Promise<void> {
  const detail = props.detail;
  const current = ++historyVersion;
  history.value = null; historyError.value = '';
  if (!detail) return;
  const ids = [...new Set([detail.party?.id, detail.workflow.contactId, ...detail.contacts.slice(0, 4).map(person => person.id)].filter((id): id is number => id != null))];
  if (!ids.length) return;
  const results = await Promise.allSettled(ids.map(id => req<ContactHistory>(`/api/contacts/${id}/history`, undefined, { timeoutMs: 20_000 })));
  if (current !== historyVersion) return;
  const seen = new Set<number>();
  const actions = results.flatMap(result => result.status === 'fulfilled' ? result.value.actions : []).filter(item => !seen.has(item.id) && seen.add(item.id));
  history.value = { records: [], actions, items: [] };
  if (results.every(result => result.status === 'rejected')) historyError.value = t('Переписку клиента загрузить не удалось.');
}

/* ---------------- ответ клиенту и заметка ---------------- */

const composerTab = ref<'client' | 'note'>('note');
const composerText = ref('');
const subject = ref('');
const sending = ref(false);
const composerError = ref('');
const composer = ref<HTMLTextAreaElement | null>(null);
const recipients = computed(() => {
  const detail = props.detail;
  if (!detail) return [];
  const list = detail.contacts.filter(person => person.email).map(person => ({ id: person.id, name: person.title, email: person.email! }));
  const partyEmail = fieldText(detail.party?.fields, 'email');
  if (detail.party && partyEmail && !list.some(item => item.email === partyEmail)) list.push({ id: detail.party.id, name: detail.party.title, email: partyEmail });
  return list;
});
const recipientId = ref<number | null>(null);
/*
 * Копия и файлы дела (GitLab #127): письмо уходило одному адресату и без
 * сформированного договора — приложить его было нельзя.
 */
const cc = ref('');
const attachIds = ref<number[]>([]);
const attachable = computed(() => (props.detail?.documents ?? []).filter((doc): doc is typeof doc & { attachmentId: number } => doc.attachmentId != null));
watch(recipients, list => {
  const preferred = list.find(item => item.id === props.detail?.workflow.contactId) ?? list[0];
  recipientId.value = preferred?.id ?? null;
}, { immediate: true });
const recipient = computed(() => recipients.value.find(item => item.id === recipientId.value) ?? null);
watch(() => props.timeZone, zone => { today.value = localToday(new Date(), zone); });
// Ниже полей ответа: immediate-watch сразу трогает composerText.
watch(() => props.detail?.record.id, () => { today.value = localToday(new Date(), props.timeZone); composerText.value = ''; cc.value = ''; attachIds.value = []; void loadHistory(); }, { immediate: true });
onBeforeUnmount(() => { historyVersion += 1; clearTimeout(toastTimer); });

async function send(): Promise<void> {
  const detail = props.detail;
  const text = composerText.value.trim();
  if (!detail || !text || sending.value) return;
  sending.value = true; composerError.value = '';
  try {
    if (composerTab.value === 'note') {
      await api.addComment(detail.record.id, text, { isHidden: true });
      emit('refresh');
      flash(t('Заметка сохранена: её видят только сотрудники'));
    } else {
      if (!recipient.value) throw new Error(t('У клиента нет почты. Добавьте адрес в карточке контакта.'));
      // recordId — письмо ложится в ленту дела, даже если адрес не узнаётся однозначно (GitLab #127).
      await api.mail.send({
        to: recipient.value.email, cc: cc.value.trim() || undefined, subject: subject.value.trim() || detail.record.title, text,
        recordId: detail.record.id, recordAttachmentIds: attachIds.value.length ? attachIds.value : undefined,
      });
      flash(cc.value.trim()
        ? t('Письмо поставлено в отправку: {v0} и копия', { v0: recipient.value.email })
        : t('Письмо поставлено в отправку: {v0}', { v0: recipient.value.email }));
      cc.value = ''; attachIds.value = [];
      emit('refresh');
      setTimeout(() => { void loadHistory(); }, 1500);
    }
    composerText.value = '';
  } catch (caught) { composerError.value = errorText(caught); }
  finally { sending.value = false; }
}
function onComposerKey(event: KeyboardEvent): void {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); }
}

/* ---------------- действия из «Сейчас нужно» ---------------- */

function run(item: NowItem, action: NowItem['actions'][number]): void {
  if (action.act === 'compose') {
    composerTab.value = 'client';
    composerText.value = action.draft ?? '';
    subject.value = props.detail?.record.title ?? '';
    void nextTick(() => { composer.value?.focus(); composer.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
  } else if (action.act === 'money') side.value = 'money';
  else if (action.act === 'docs') side.value = 'docs';
  else if (action.act === 'templates') emit('open-templates');
  else if (action.act === 'edit') emit('edit');
  else if (props.detail) emit('open-record', props.detail.record.id);
  void item;
}
function flash(text: string): void {
  toast.value = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.value = ''; }, 3600);
}
const SIDE_TABS = computed(() => [['money', t('Деньги'), null], ['docs', t('Документы'), props.detail?.documents.length || null], ['client', t('Клиент'), null]] as const);
</script>

<template>
  <div class="cw">
    <div class="cw-top">
      <Button type="button" variant="link" size="xs" class="h-auto min-h-6 gap-1.5 px-0 py-0 text-[12.5px] font-semibold" @click="emit('back')"><ArrowLeft class="size-4" />{{ t('Все сделки') }}</Button>
      <span v-if="total > 1 && position >= 0" class="cw-pager">
        {{ context ? `${context} · ` : '' }}{{ position + 1 }} {{ t('из') }} {{ total }}
        <Button type="button" variant="ghost" size="icon-xs" class="size-6 text-muted-foreground" :disabled="position <= 0" :aria-label="t('Предыдущая')" :title="t('Предыдущая (Alt+↑)')" @click="emit('step', -1)"><ChevronLeft class="size-4" /></Button>
        <Button type="button" variant="ghost" size="icon-xs" class="size-6 text-muted-foreground" :disabled="position >= total - 1" :aria-label="t('Следующая')" :title="t('Следующая (Alt+↓)')" @click="emit('step', 1)"><ChevronRight class="size-4" /></Button>
      </span>
      <Button v-if="detail" type="button" variant="link" size="xs" class="ml-auto h-auto min-h-6 gap-1 px-0 py-0 text-xs font-medium" @click="emit('open-record', detail.record.id)">{{ t('Полная карточка') }}<ArrowUpRight class="size-4" /></Button>
    </div>

    <div v-if="loading && !detail" class="dw-loading" role="status">{{ t('Открываем сделку…') }}</div>
    <div v-else-if="error && !detail" class="dw-error flex flex-wrap items-center gap-2" role="alert"><span>{{ error }}</span> <Button type="button" variant="link" size="xs" class="h-auto min-h-6 px-1.5 py-0" @click="emit('retry')">{{ t('Повторить') }}</Button> <Button type="button" variant="link" size="xs" class="h-auto min-h-6 px-1.5 py-0" @click="emit('back')">{{ t('К списку') }}</Button></div>

    <div v-else-if="detail" class="cw-grid">
      <div class="cw-main">
        <header class="cw-head">
          <div class="cw-head-row">
            <div class="cw-title">
              <span class="muted">{{ detail.record.kind === 'deal' ? t('Сделка') : t('Договор') }} #{{ detail.record.id }} · {{ detail.party?.title ?? t('клиент не выбран') }} {{ t('· ответственный:') }} {{ owner }}</span>
              <h1 ref="heading" tabindex="-1">{{ detail.record.title }}</h1>
            </div>
            <div class="cw-sum">
              <span class="cw-stage">{{ detail.record.stageName ?? t('Без этапа') }}</span>
              <span v-if="money" class="muted tabular-nums"> {{ t('получено') }} <b v-if="money.currencies">{{ paymentLabel(money, detail.record.currency) }}</b>
                <template v-else><b>{{ moneyText(money.paid, detail.record.currency) }}</b> {{ t('из') }} {{ moneyText(detail.record.amount ?? detail.record.invoicedAmount, detail.record.currency) }}</template>
                <template v-if="unallocated >= 0.5"> {{ t('· ещё') }} {{ moneyText(unallocated, detail.record.currency) }} {{ t('без счёта') }}</template>
              </span>
            </div>
          </div>
          <ol class="cw-track" :aria-label="t('Путь сделки')">
            <li v-for="(point, index) in path" :key="point.key" class="cw-cp" :class="point.state">
              <span class="node" aria-hidden="true">{{ point.state === 'ok' ? '✓' : point.state === 'warn' ? '!' : point.state === 'wait' ? '◷' : index + 1 }}</span>
              <span class="nm">{{ point.name }}</span>
              <span class="st">{{ point.status }}</span>
              <span class="src">{{ point.source }}</span>
            </li>
          </ol>
        </header>

        <section class="cw-now" :aria-label="t('Сейчас нужно')">
          <div class="cw-now-h"><span>{{ t('Сейчас нужно') }}</span><span class="muted">{{ now.length ? [needCount ? t('{v0} нужно сделать', { v0: needCount }) : '', watchCount ? t('{v0} на контроле', { v0: watchCount }) : ''].filter(Boolean).join(' · ') : t('всё по плану') }}</span></div>
          <article v-for="item in now" :key="item.key" class="cw-act" :class="item.tone">
            <div class="cw-act-h"><b>{{ item.title }}</b><span class="cw-pill" :class="item.pillTone">{{ item.pill }}</span></div>
            <p class="why">{{ item.why }}</p>
            <div class="btns"><Button v-for="action in item.actions" :key="action.label" type="button" :variant="action.primary ? 'default' : 'outline'" size="xs" @click="run(item, action)">{{ action.label }}</Button></div>
          </article>
          <p v-if="!now.length" class="cw-calm">{{ t('Просрочек нет, решений от вас сейчас не ждём. Когда появится счёт, срок или оплата, здесь будет следующий шаг.') }}</p>
        </section>

        <section class="cw-feed" :aria-label="t('Лента сделки')">
          <div class="cw-filters">
            <Button v-for="[key, label] in FEED_KINDS" :key="key" type="button" variant="secondary" size="xs" :selected="feedKind === key" :aria-pressed="feedKind === key" :disabled="key !== 'all' && !feedCount(key)" class="h-auto min-h-6 gap-1.5 rounded-full px-2.5 py-0.5 text-xs" @click="feedKind = key">{{ label }}<span v-if="feedCount(key)" class="n">{{ feedCount(key) }}</span></Button>
            <span class="muted">{{ t('почта · заметки · ERP · 1С') }}</span>
          </div>
          <p v-if="historyError" class="muted">{{ historyError }}</p>
          <template v-for="group in days" :key="group.day">
            <div class="cw-day">{{ group.label }}</div>
            <div v-for="item in group.items" :key="item.id" class="cw-ev">
              <span class="cw-av" :class="item.tone">{{ initials(item.who) }}</span>
              <div class="cw-ev-body">
                <div class="meta"><b>{{ item.who }}</b><span v-if="item.badge" class="cw-badge" :class="BADGE[item.badge]">{{ item.badge }}</span><span v-if="item.time || item.day !== today" class="tabular-nums">{{ feedTime(item.day, item.time, today) }}</span><span v-if="item.sub" class="sub">{{ item.sub }}</span></div>
                <CaseBubble :item="item" />
              </div>
            </div>
          </template>
          <p v-if="!days.length" class="muted cw-empty">{{ feed.length ? t('В этом разделе ленты пусто.') : t('Событий по сделке пока нет. Здесь появятся письма клиента, документы, счета и оплаты из 1С.') }}</p>
        </section>

        <form class="cw-composer" :class="{ 'cw-composer-note': composerTab === 'note' }" @submit.prevent="send">
          <div class="cw-ctabs" role="tablist" :aria-label="t('Кому пишем')">
            <Button type="button" role="tab" variant="ghost" size="xs" :aria-selected="composerTab === 'note'" class="h-auto min-h-6 rounded-none border-x-0 border-t-0 border-b-2 px-0 pb-0.5 pt-0 text-xs hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0" :class="composerTab === 'note' ? 'border-[var(--warning)] font-semibold text-[var(--warning)]' : 'border-transparent text-muted-foreground hover:text-foreground'" @click="composerTab = 'note'">{{ t('Заметка для своих') }}</Button>
            <Button type="button" role="tab" variant="ghost" size="xs" :aria-selected="composerTab === 'client'" class="h-auto min-h-6 rounded-none border-x-0 border-t-0 border-b-2 px-0 pb-0.5 pt-0 text-xs hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0" :class="composerTab === 'client' ? 'border-primary font-semibold text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'" @click="composerTab = 'client'">{{ t('Клиенту') }}</Button>
          </div>
          <div v-if="composerTab === 'client'" class="cw-to">
            <template v-if="recipients.length">
              <span class="cw-badge">@</span>
              <Select
                :model-value="recipientId != null ? String(recipientId) : undefined"
                @update:model-value="(v) => { if (v != null) recipientId = Number(v); }"
              >
                <SelectTrigger class="h-8 w-auto min-w-48" :aria-label="t('Получатель')">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="person in recipients" :key="person.id" :value="String(person.id)">{{ person.name }} · {{ person.email }}</SelectItem>
                </SelectContent>
              </Select>
              <input v-model="subject" type="text" :placeholder="t('Тема: {v0}', { v0: detail.record.title })" :aria-label="t('Тема письма')">
              <input v-model="cc" type="text" :placeholder="t('Копия: адреса через запятую')" :aria-label="t('Копия')">
              <span v-if="attachable.length" class="cw-attach">
                <span class="muted">{{ t('Вложить:') }}</span>
                <label v-for="doc in attachable" :key="doc.id"><input v-model="attachIds" type="checkbox" :value="doc.attachmentId"> {{ doc.name }}</label>
              </span>
            </template>
            <span v-else class="muted">{{ t('У клиента и его контактов нет почты. Добавьте адрес в карточке, чтобы писать отсюда.') }}</span>
          </div>
          <span v-else class="cw-note-hint cw-to">{{ t('Внутренняя заметка: видят только сотрудники, клиенту не отправляется.') }}</span>
          <textarea ref="composer" v-model="composerText" rows="2" :placeholder="composerTab === 'client' ? t('Сообщение клиенту…') : t('Заметка для своих…')" :aria-label="composerTab === 'client' ? t('Сообщение клиенту') : t('Заметка')" @keydown="onComposerKey" />
          <div class="cw-send">
            <span class="muted">{{ composerError || (composerTab === 'client' ? t('Уйдёт письмом с вашего ящика. Ctrl+Enter — отправить.') : t('Ctrl+Enter — сохранить заметку.')) }}</span>
            <Button type="submit" :variant="composerTab === 'client' ? 'default' : 'outline'" size="xs" :class="composerTab === 'note' ? 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-foreground hover:bg-[var(--tone-warning-bg)]' : ''" :disabled="sending || !composerText.trim() || (composerTab === 'client' && !recipient)">{{ sending ? t('Отправляем…') : composerTab === 'client' ? t('Отправить') : t('Сохранить заметку') }}</Button>
          </div>
        </form>
      </div>

      <aside class="cw-side" :aria-label="t('Подробности сделки')">
        <div class="cw-side-tabs" role="tablist">
          <Button v-for="[key, label, count] in SIDE_TABS" :key="key" type="button" role="tab" variant="ghost" size="xs" :aria-selected="side === key" class="h-auto rounded-none border-x-0 border-t-0 border-b-2 px-2 pb-2.5 pt-2 text-xs hover:bg-transparent active:bg-transparent focus-visible:focus-ring-inset motion-safe:active:translate-y-0" :class="side === key ? 'border-primary font-semibold text-primary' : 'border-transparent text-muted-foreground hover:text-foreground'" @click="side = key">{{ label }}<span v-if="count" class="n">{{ count }}</span></Button>
        </div>
        <div class="cw-side-body" role="tabpanel">
          <template v-if="side === 'money'">
            <CaseMoney :key="`money-${detail.record.id}`" :detail="detail" :today="today" :time-zone="timeZone" @edit="emit('edit')" @changed="message => { flash(message); emit('refresh') }" @open-record="id => emit('open-record', id)" />
            <CollectionPanel :key="`collection-${detail.record.id}`" :record-id="detail.record.id" :may-edit="detail.capabilities.canEdit" @changed="emit('refresh')" @open-record="id => emit('open-record', id)" />
          </template>
          <WorkflowDocuments v-else-if="side === 'docs'" :key="`docs-${detail.record.id}`" :detail="detail" :time-zone="timeZone" @saved="value => emit('saved', value)" @refresh="emit('refresh')" @open-record="id => emit('open-record', id)" @open-templates="emit('open-templates')" />
          <WorkflowClient v-else :key="`client-${detail.record.id}`" :detail="detail" @refresh="emit('refresh')" @open-record="id => emit('open-record', id)" />
        </div>
      </aside>
    </div>
    <div v-if="toast" class="wh-toast" role="status" aria-live="polite">{{ toast }}</div>
  </div>
</template>
