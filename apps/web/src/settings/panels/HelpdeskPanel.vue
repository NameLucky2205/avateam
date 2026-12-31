<script setup lang="ts">
/**
 * Распределение обращений: общая очередь или автоматически по нагрузке.
 *
 * Решение владельца (12.10.2026): по умолчанию обращение падает в общую очередь
 * линии и его берёт тот, кто первым нажал «Взять в работу» — от этого зависит
 * фонд оплаты труда операторов. Тумблер включает раздачу по нагрузке. Рядом —
 * кто операторы каждой линии: включать раздачу вслепую нельзя, иначе обращения
 * уйдут людям не из поддержки.
 */
import { computed, onMounted, ref } from 'vue';
import { Loader2 } from '@/components/icons';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import { confirmAction, TEAM_FEED_HELP } from '@/lib/action-help';
import { partialLoad } from '@/lib/partial-load';
import MailToggle from '../../mail/settings/MailToggle.vue';
import { req } from '../../http';
import {
  SLA_LEVEL_KEYS, canonicalSlaLevel, formatReaction, slaSettingsError,
  type SlaLevelLimits, type SlaSettings, type TicketSlaStatus,
} from '@avateam/shared';
import { api, type TeamRow } from '../../api';
import HelpdeskRoutingPanel from './HelpdeskRoutingPanel.vue';
import HelpdeskSlaPreview from './HelpdeskSlaPreview.vue';
import { t as tr } from '@/i18n';

interface LineOperator { id: number; name: string }
interface Line {
  botId: number | null;
  title: string;
  channel: string | null;
  isActive: boolean;
  source: 'bot' | 'team' | 'none';
  teamName: string | null;
  operators: LineOperator[];
}
interface SupportMailbox {
  id: number;
  address: string;
  ownerName: string;
  enabled: boolean;
  supportLine: boolean;
  /** Рабочий ящик: переписка с клиентами видна команде в карточке контрагента. */
  teamFeed: boolean;
  teamId: number | null;
  lastSuccessAt: string | null;
}
interface HelpdeskSettings {
  distribution: { mode: 'queue' | 'auto'; updatedAt: string | null };
  lines: Line[];
  mailboxes: SupportMailbox[];
  sla: SlaSettings;
  slaStatuses: TicketSlaStatus[];
}

const CHANNEL_LABEL: Record<string, string> = { telegram: 'Telegram', max: 'MAX', whatsapp: 'WhatsApp', email: tr('Почта') };
const AUTO_HINT = tr('Выключено — обращение падает в общую очередь, уведомление получают все операторы линии, ')
  + tr('исполнителем становится тот, кто первым нажал «Взять в работу». Включено — новое обращение сразу получает ')
  + tr('оператор, у которого сегодня меньше всего обращений; при равенстве — у кого меньше открытых, дальше по очереди.');

const data = ref<HelpdeskSettings | null>(null);
const loading = ref(true);
const saving = ref(false);
const error = ref('');
const auto = computed(() => data.value?.distribution.mode === 'auto');

function message(e: unknown): string {
  return e instanceof Error ? e.message : tr('Непредвиденная ошибка');
}

const TEAM_DEFAULT = '__default__';
const teams = ref<TeamRow[]>([]);

// ─── SLA: рабочее время и лимиты по уровню клиента ──────────────────────────
const WEEK = [[1, tr('Пн')], [2, tr('Вт')], [3, tr('Ср')], [4, tr('Чт')], [5, tr('Пт')], [6, tr('Сб')], [7, tr('Вс')]] as const;
interface SlaDraft {
  workHours: boolean; timeZone: string; days: number[]; from: string; to: string; overnight: boolean;
  levels: Record<string, { new: string; in_progress: string }>;
}
const slaDraft = ref<SlaDraft | null>(null);
const slaSaving = ref(false);

function levelLimitsFrom(levels: SlaSettings['levels'], canonical: string): SlaLevelLimits | undefined {
  if (Object.hasOwn(levels, canonical)) return levels[canonical];
  for (const [key, value] of Object.entries(levels)) {
    if (canonicalSlaLevel(key) === canonical) return value;
  }
  return undefined;
}

function toDraft(s: SlaSettings): SlaDraft {
  const levels = Object.fromEntries(SLA_LEVEL_KEYS.map((l) => {
    const limits = levelLimitsFrom(s.levels, l);
    return [l, {
      new: limits?.new != null ? String(limits.new) : '',
      in_progress: limits?.in_progress != null ? String(limits.in_progress) : '',
    }];
  }));
  return {
    workHours: s.schedule != null, timeZone: s.schedule?.timeZone ?? 'Europe/Moscow',
    overnight: s.schedule?.overnight === true,
    days: s.schedule?.days ?? [1, 2, 3, 4, 5], from: s.schedule?.from ?? '09:00', to: s.schedule?.to ?? '18:00', levels,
  };
}

function toggleDay(d: number): void {
  if (!slaDraft.value) return;
  const days = slaDraft.value.days;
  slaDraft.value = { ...slaDraft.value, days: days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort() };
}

function slaBody(d: SlaDraft): SlaSettings {
  const num = (v: string) => (v.trim() ? Number(v) : undefined);
  return {
    schedule: d.workHours ? {
      timeZone: d.timeZone, days: d.days, from: d.from, to: d.to,
      ...(d.overnight ? { overnight: true } : {}),
    } : null,
    levels: Object.fromEntries(SLA_LEVEL_KEYS.map((l) => [l, { new: num(d.levels[l]!.new), in_progress: num(d.levels[l]!.in_progress) }])),
  };
}

const draftSettings = computed(() => slaDraft.value && slaBody(slaDraft.value));
const slaProblem = computed(() => draftSettings.value && slaSettingsError(draftSettings.value));

function statusLimit(key: string): string {
  const status = data.value?.slaStatuses?.find(s => s.key === key);
  return status ? String(status.minutes ?? tr('без срока')) : '—';
}

async function saveSla(): Promise<void> {
  const body = draftSettings.value;
  if (!body || slaSaving.value || slaProblem.value) return;
  slaSaving.value = true;
  try {
    data.value = await req<HelpdeskSettings>('/api/helpdesk/sla', { method: 'PUT', body: JSON.stringify(body) });
    slaDraft.value = toDraft(data.value.sla);
    toast.success(tr('SLA сохранён — новые сроки действуют для новых обращений и смен статуса'));
  } catch (e) {
    toast.error(message(e));
  } finally {
    slaSaving.value = false;
  }
}

// ─── Время реакции операторов ───────────────────────────────────────────────
interface OperatorReaction { userId: number; name: string; taken: number; medianSeconds: number; avgSeconds: number }
interface HelpdeskStats { days: number; operators: OperatorReaction[]; queue: { waiting: number; oldestWaitingSeconds: number | null } }
const PERIODS = [1, 7, 30, 90] as const;
const PERIOD_OPTIONS: ReadonlyArray<SegmentedOption<number>> = PERIODS.map((d) => ({
  value: d,
  label: d === 1 ? tr('Сутки') : tr('{v0} дней', { v0: d }),
}));
const stats = ref<HelpdeskStats | null>(null);
const statsDays = ref<number>(7);
/** Сводка не пришла: без этого блок просто пропадал, будто считать нечего. */
const statsError = ref('');

async function loadStats(days: number): Promise<void> {
  statsDays.value = days;
  statsError.value = '';
  try {
    stats.value = await req<HelpdeskStats>(`/api/helpdesk/stats?days=${days}`);
  } catch (e) {
    stats.value = null;
    statsError.value = tr('Сводку по реакции загрузить не удалось: {v0}', { v0: message(e) });
  }
}

// ─── Шаблоны ответов клиенту ─────────────────────────────────────────────────
interface TemplateDraft { id: string; title: string; text: string }
interface TemplateItemError { field: 'title' | 'text'; message: string }
let templateSeq = 0;
const templates = ref<TemplateDraft[]>([]);
const templatesSaving = ref(false);
/**
 * Шаблоны не загрузились. Сохранение тогда запрещено: PUT заменяет список
 * целиком, и «пустой» список поверх настоящего стёр бы все шаблоны.
 */
const templatesError = ref('');
const templatesValidationShown = ref(false);
const TEMPLATE_HINT = tr('Подстановки: {{клиент}} — имя клиента, {{номер}} — номер обращения, {{оператор}} — кто отвечает.');

/**
 * Проверка одного шаблона (GitLab #569):
 *  - полностью пустой шаблон (пусты и название, и текст) допускается и отбрасывается при сохранении;
 *  - частично заполненный (есть только название или только текст) блокирует сохранение с ошибкой,
 *    чтобы не удалять введённые данные молча.
 */
function templateItemError(item: TemplateDraft): TemplateItemError | null {
  const hasTitle = item.title.trim().length > 0;
  const hasText = item.text.trim().length > 0;
  if (!hasTitle && !hasText) return null;
  if (!hasTitle) return { field: 'title', message: tr('У шаблона нужно название') };
  if (!hasText) return { field: 'text', message: tr('Шаблон пустой') };
  return null;
}

const templateErrors = computed(() => {
  const out = new Map<string, TemplateItemError>();
  if (!templatesValidationShown.value) return out;
  for (const item of templates.value) {
    const issue = templateItemError(item);
    if (issue) out.set(item.id, issue);
  }
  return out;
});

function addTemplate(): void {
  templates.value = [...templates.value, { id: `t${Date.now()}_${++templateSeq}`, title: '', text: '' }];
}
function removeTemplate(id: string): void {
  templates.value = templates.value.filter((t) => t.id !== id);
}
async function saveTemplates(): Promise<void> {
  if (templatesError.value || templatesSaving.value) return;
  const hasPartial = templates.value.some((item) => templateItemError(item) !== null);
  if (hasPartial) {
    templatesValidationShown.value = true;
    return;
  }
  templatesSaving.value = true;
  try {
    // Отбрасываем только полностью пустые черновики (оба поля пусты).
    const clean = templates.value.filter((item) => item.title.trim() || item.text.trim());
    templates.value = await req<TemplateDraft[]>('/api/helpdesk/reply-templates', { method: 'PUT', body: JSON.stringify(clean) });
    templatesValidationShown.value = false;
    toast.success(tr('Шаблоны ответов сохранены'));
  } catch (e) {
    toast.error(message(e));
  } finally {
    templatesSaving.value = false;
  }
}
const savingBox = ref<number | null>(null);

/**
 * Ящик поддержки: письма клиентов в него становятся обращениями команды, а из
 * карточки обращения клиенту отвечают письмом с этого ящика.
 */
async function saveMailbox(box: SupportMailbox, patch: Partial<Pick<SupportMailbox, 'supportLine' | 'teamId'>>): Promise<void> {
  if (savingBox.value != null) return;
  savingBox.value = box.id;
  const next = { supportLine: patch.supportLine ?? box.supportLine, teamId: patch.teamId === undefined ? box.teamId : patch.teamId };
  try {
    data.value = await req<HelpdeskSettings>(`/api/helpdesk/mailboxes/${box.id}`, { method: 'PUT', body: JSON.stringify(next) });
    if (patch.supportLine !== undefined) {
      toast.success(next.supportLine ? tr('Письма на {v0} теперь становятся обращениями', { v0: box.address }) : tr('{v0} больше не ящик поддержки', { v0: box.address }));
    }
  } catch (e) {
    toast.error(message(e));
  } finally {
    savingBox.value = null;
  }
}

/**
 * Рабочий ящик: его переписка с клиентами видна в карточке контрагента всем, кому
 * видна сама карточка. Включение раскрывает чужую почту — спрашиваем явно.
 */
async function saveTeamFeed(box: SupportMailbox, input: HTMLInputElement): Promise<void> {
  const teamFeed = input.checked;
  // Флажок браузер переключает сам. Отмена или отказ сервера данных не меняют —
  // возвращаем его руками, иначе он показывал бы «виден команде» у личного ящика.
  const revert = (): void => { input.checked = box.teamFeed || box.supportLine; };
  if (savingBox.value != null || !data.value) { revert(); return; }
  if (teamFeed && !(await confirmAction(tr('Сделать {v0} рабочим ящиком?', { v0: box.address }), TEAM_FEED_HELP))) { revert(); return; }
  savingBox.value = box.id;
  try {
    await api.mail.setTeamFeed(box.id, teamFeed);
    data.value = { ...data.value, mailboxes: data.value.mailboxes.map(b => (b.id === box.id ? { ...b, teamFeed } : b)) };
    toast.success(teamFeed ? tr('Переписка {v0} с клиентами видна команде', { v0: box.address }) : tr('{v0} снова личный: коллеги его писем не видят', { v0: box.address }));
  } catch (e) {
    revert();
    toast.error(message(e));
  } finally {
    savingBox.value = null;
  }
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  templatesError.value = '';
  templatesValidationShown.value = false;
  try {
    // Без списка команд выбор у ящика показал бы «по умолчанию» вместо
    // настоящей команды — говорим, что список не пришёл.
    const parts = partialLoad();
    teams.value = await parts.part(api.teams(), [], tr('команды'));
    const partsMessage = parts.message();
    if (partsMessage) toast.error(partsMessage, { id: 'helpdesk-parts' });
    try {
      templates.value = await req<TemplateDraft[]>('/api/helpdesk/reply-templates');
    } catch (e) {
      templates.value = [];
      templatesError.value = tr('Шаблоны не загрузились: {v0}. Сохранение отключено, чтобы не затереть их пустым списком — обновите страницу.', { v0: message(e) });
    }
    void loadStats(statsDays.value);
    data.value = await req<HelpdeskSettings>('/api/helpdesk/settings');
    slaDraft.value = toDraft(data.value.sla);
  } catch (e) {
    error.value = message(e);
  } finally {
    loading.value = false;
  }
}

async function setAuto(value: boolean): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  try {
    data.value = await req<HelpdeskSettings>('/api/helpdesk/settings', {
      method: 'PUT', body: JSON.stringify({ mode: value ? 'auto' : 'queue' }),
    });
    toast.success(value ? tr('Новые обращения будут распределяться автоматически') : tr('Новые обращения снова падают в общую очередь'));
  } catch (e) {
    toast.error(message(e));
  } finally {
    saving.value = false;
  }
}

function lineKey(l: Line): string {
  return `${l.botId ?? ''}:${l.channel ?? ''}:${l.title}`;
}

function lineTitle(l: Line): string {
  const channel = l.channel ? CHANNEL_LABEL[l.channel] ?? l.channel : null;
  return channel ? `${l.title} · ${channel}` : l.title;
}

function sourceText(l: Line): string {
  if (l.source === 'bot') return tr('операторы из настроек бота');
  if (l.source === 'team') return tr('вся команда «{v0}»', { v0: l.teamName ?? '—' });
  return tr('операторов нет — обращения ждут в очереди без уведомлений');
}

onMounted(load);
</script>

<template>
  <div class="space-y-5">
    <div v-if="loading" class="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" />{{ tr('Загружаем…') }} </div>
    <p v-else-if="error" class="text-sm text-destructive">{{ error }}</p>
    <template v-else-if="data">
      <MailToggle
        :model-value="auto"
        :label="tr('Распределять обращения автоматически')"
        :hint="AUTO_HINT"
        :disabled="saving"
        @update:model-value="setAuto"
      />
      <HelpdeskRoutingPanel :lines="data.lines" :mailboxes="data.mailboxes" />
      <p class="text-xs text-muted-foreground"> {{ tr('Действует на новые обращения. Уже распределённые остаются у своих исполнителей. Время реакции — от поступления до «Взять в работу» — видно в карточке обращения.') }} </p>

      <section class="space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-sm font-medium">{{ tr('Время реакции операторов') }}</h3>
          <SegmentedControl
            :model-value="statsDays"
            :options="PERIOD_OPTIONS"
            mode="radio"
            size="xs"
            :aria-label="tr('Период')"
            @update:model-value="loadStats"
          />
        </div>
        <Banner v-if="statsError" tone="danger">
          {{ statsError }}
          <template #actions>
            <Button type="button" variant="destructive-soft" size="xs" @click="loadStats(statsDays)"> {{ tr('Повторить') }} </Button>
          </template>
        </Banner>
        <p v-if="stats" class="text-xs text-muted-foreground"> {{ tr('Сейчас в очереди:') }} <b class="text-foreground">{{ stats.queue.waiting }}</b>
          <template v-if="stats.queue.oldestWaitingSeconds != null">{{ tr(', самое давнее ждёт') }} {{ formatReaction(stats.queue.oldestWaitingSeconds) }}</template>{{ tr('. Время реакции — от поступления обращения до «Взять в работу».') }} </p>
        <table v-if="stats?.operators.length" class="w-full text-sm">
          <thead>
            <tr class="text-left text-xs text-muted-foreground">
              <th class="py-1 font-normal">{{ tr('Оператор') }}</th><th class="py-1 font-normal">{{ tr('Взял') }}</th>
              <th class="py-1 font-normal">{{ tr('Медиана') }}</th><th class="py-1 font-normal">{{ tr('Среднее') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="o in stats.operators" :key="o.userId" class="border-t">
              <td class="py-1">{{ o.name }}</td><td class="py-1 tabular-nums">{{ o.taken }}</td>
              <td class="py-1">{{ formatReaction(o.medianSeconds) }}</td><td class="py-1">{{ formatReaction(o.avgSeconds) }}</td>
            </tr>
          </tbody>
        </table>
        <p v-else-if="stats" class="text-xs text-muted-foreground">{{ tr('За выбранный период обращения в работу не брали.') }}</p>
      </section>

      <section v-if="slaDraft" class="space-y-2">
        <h3 class="text-sm font-medium">{{ tr('SLA: сроки ответа') }}</h3>
        <p class="text-xs text-muted-foreground"> {{ tr('Сколько минут обращение может быть в статусе «Новое» (никто не взял) и «В работе» — для каждого уровня клиента. Для пустого поля действует лимит статуса. Если срок в статусе отключён, лимит уровня не применяется. «Приоритетный» — есть действующий договор, «Стандартный» — организация без договора, «Базовый» — организация не указана.') }} </p>
        <table class="text-sm">
          <thead><tr class="text-left text-xs text-muted-foreground">
            <th class="pr-3 font-normal">{{ tr('Уровень') }}</th><th class="pr-3 font-normal">{{ tr('«Новое», мин') }}</th><th class="font-normal">{{ tr('«В работе», мин') }}</th>
          </tr></thead>
          <tbody>
            <tr v-for="l in SLA_LEVEL_KEYS" :key="l">
              <td class="py-1 pr-3">{{ tr(l) }}</td>
              <td class="py-1 pr-3"><input v-model="slaDraft.levels[l]!.new" inputmode="numeric" class="h-8 w-24 rounded-md border border-input bg-background px-2" :aria-label="tr('{v0}: лимит «Новое», минут', { v0: tr(l) })" :placeholder="statusLimit('new')" /></td>
              <td class="py-1"><input v-model="slaDraft.levels[l]!.in_progress" inputmode="numeric" class="h-8 w-24 rounded-md border border-input bg-background px-2" :aria-label="tr('{v0}: лимит «В работе», минут', { v0: tr(l) })" :placeholder="statusLimit('in_progress')" /></td>
            </tr>
          </tbody>
        </table>
        <MailToggle v-model="slaDraft.workHours" :label="tr('Считать только рабочее время')"
          :hint="tr('Срок идёт только в выбранные дни и часы. Остаток времени переносится на начало следующей смены.')" />
        <MailToggle v-if="slaDraft.workHours" v-model="slaDraft.overnight" :label="tr('Смена заканчивается на следующий день')"
          :hint="tr('Отметьте дни начала смены. Например, для работы с пятницы 22:00 до субботы 06:00 выберите пятницу.')" />
        <div v-if="slaDraft.workHours" class="flex flex-wrap items-center gap-2 text-sm">
          <ButtonGroup :aria-label="tr('Рабочие дни')">
            <Button
              v-for="[d, label] in WEEK"
              :key="d"
              type="button"
              variant="outline"
              size="xs"
              :selected="slaDraft.days.includes(d)"
              :aria-pressed="slaDraft.days.includes(d)"
              class="px-2"
              @click="toggleDay(d)"
            >{{ label }}</Button>
          </ButtonGroup>
          <span class="ml-2 text-xs text-muted-foreground">{{ tr('с') }}</span>
          <input v-model="slaDraft.from" type="time" class="h-8 rounded-md border border-input bg-background px-2" :aria-label="tr('Начало рабочего дня')" />
          <span class="text-xs text-muted-foreground">{{ tr('до') }}</span>
          <input v-model="slaDraft.to" type="time" class="h-8 rounded-md border border-input bg-background px-2" :aria-label="tr('Конец рабочего дня')" />
          <input v-model="slaDraft.timeZone" class="h-8 w-44 rounded-md border border-input bg-background px-2" :aria-label="tr('Часовой пояс')" placeholder="Europe/Moscow" />
        </div>
        <p v-if="slaProblem" role="alert" class="text-xs text-destructive">{{ slaProblem }}</p>
        <HelpdeskSlaPreview v-show="!slaProblem" :settings="slaProblem ? null : draftSettings"
          :statuses="data.slaStatuses ?? []" :levels="SLA_LEVEL_KEYS" />
        <Button type="button" variant="default" size="sm" :disabled="slaSaving || !!slaProblem" @click="saveSla">{{ slaSaving ? tr('Сохраняем…') : tr('Сохранить SLA') }}</Button>
      </section>

      <section class="space-y-2">
        <h3 class="text-sm font-medium">{{ tr('Шаблоны ответов клиенту') }}</h3>
        <p class="text-xs text-muted-foreground"> {{ tr('Готовые фразы выбираются в поле «Ответ клиенту» карточки обращения.') }} {{ TEMPLATE_HINT }}
        </p>
        <p v-if="templatesError" class="text-xs text-destructive">{{ templatesError }}</p>
        <div v-for="t in templates" :key="t.id" class="space-y-1.5 rounded-lg border p-3">
          <div class="flex items-center gap-2">
            <input v-model="t.title"
              :class="['h-8 flex-1 rounded-md border bg-background px-2 text-sm', templateErrors.get(t.id)?.field === 'title' ? 'border-destructive' : 'border-input']"
              :aria-invalid="templateErrors.get(t.id)?.field === 'title' ? 'true' : undefined"
              :placeholder="tr('Название, например «Приняли обращение»')" maxlength="80" :aria-label="tr('Название шаблона')" />
            <Button type="button" variant="destructive-soft" size="xs" @click="removeTemplate(t.id)">{{ tr('Удалить') }}</Button>
          </div>
          <textarea v-model="t.text" rows="3" maxlength="4000"
            :class="['w-full rounded-md border bg-background px-2 py-1.5 text-sm', templateErrors.get(t.id)?.field === 'text' ? 'border-destructive' : 'border-input']"
            :aria-invalid="templateErrors.get(t.id)?.field === 'text' ? 'true' : undefined"
            :placeholder="tr('Здравствуйте, {{клиент}}! Обращение №{{номер}} принято, ответим в течение часа.')" :aria-label="tr('Текст шаблона')" />
          <p v-if="templateErrors.get(t.id)" role="alert" class="text-xs text-destructive">{{ templateErrors.get(t.id)!.message }}</p>
        </div>
        <p v-if="templateErrors.size" role="alert" class="text-xs text-destructive">
          {{ tr('Заполните название и текст у всех шаблонов или удалите незаполненные') }}
        </p>
        <div class="flex gap-2">
          <Button type="button" variant="outline" size="sm" :disabled="templates.length >= 50" @click="addTemplate">{{ tr('Добавить шаблон') }}</Button>
          <Button type="button" variant="default" size="sm" :disabled="templatesSaving || !!templatesError" @click="saveTemplates">{{ templatesSaving ? tr('Сохраняем…') : tr('Сохранить шаблоны') }}</Button>
        </div>
      </section>

      <section class="space-y-2">
        <h3 class="text-sm font-medium">{{ tr('Ящики поддержки') }}</h3>
        <p class="text-xs text-muted-foreground"> {{ tr('Письмо клиента в отмеченный ящик становится обращением: попадает в очередь команды, ему ставится срок SLA, а ответ из карточки обращения уходит письмом с этого же ящика. Автоответы и рассылки обращениями не становятся. Ящики подключают сотрудники в «Моя почта». Отметка «Переписка видна команде» делает ящик рабочим: его письма клиентам и от клиентов появляются в карточке контрагента у всех, кому она видна. Личные ящики без отметки в общую ленту не попадают.') }} </p>
        <p v-if="!data.mailboxes.length" class="text-xs text-muted-foreground">{{ tr('Подключённых ящиков нет.') }}</p>
        <ul v-else class="divide-y rounded-lg border">
          <li v-for="box in data.mailboxes" :key="box.id" class="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
            <div class="min-w-0 flex-1">
              <MailToggle
                :model-value="box.supportLine"
                :label="box.address"
                :hint="tr('Подключён у: {v0}{v1}', { v0: box.ownerName, v1: box.enabled ? '' : tr(' · приём выключен') })"
                :disabled="savingBox != null"
                @update:model-value="(v) => saveMailbox(box, { supportLine: v })"
              />
            </div>
            <label
              class="flex items-center gap-1.5 text-xs"
              :class="box.supportLine ? 'text-muted-foreground' : 'cursor-pointer'"
              :title="box.supportLine ? tr('Письма ящика поддержки команда видит всегда') : tr('Письма этого ящика, привязанные к контактам, видны в карточке контрагента')"
            >
              <input
                type="checkbox"
                class="size-3.5"
                :data-test="`team-feed-${box.id}`"
                :checked="box.teamFeed || box.supportLine"
                :disabled="box.supportLine || savingBox != null"
                @change="saveTeamFeed(box, $event.target as HTMLInputElement)"
              />
              {{ tr('Переписка видна команде') }}
            </label>
            <Select
              v-if="box.supportLine"
              :model-value="box.teamId != null ? String(box.teamId) : TEAM_DEFAULT"
              :disabled="savingBox != null"
              @update:model-value="saveMailbox(box, { teamId: $event === TEAM_DEFAULT ? null : Number($event) })"
            >
              <SelectTrigger class="h-8 w-48 text-xs" :aria-label="tr('Команда обращений ящика {v0}', { v0: box.address })">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem :value="TEAM_DEFAULT">{{ tr('Команда по умолчанию') }}</SelectItem>
                <SelectItem v-for="t in teams" :key="t.id" :value="String(t.id)">{{ tr('Команда «') }}{{ t.name }}»</SelectItem>
              </SelectContent>
            </Select>
          </li>
        </ul>
      </section>

      <section class="space-y-2">
        <h3 class="text-sm font-medium">{{ tr('Линии и их операторы') }}</h3>
        <ul class="divide-y rounded-lg border">
          <!-- Ключ не botId: у ящиков поддержки и «без бота» он null у всех, и Vue
               путал строки (аудит 16.10.2026). Канал и название различают линии. -->
          <li v-for="l in data.lines" :key="lineKey(l)" class="space-y-0.5 px-3 py-2 text-sm">
            <div class="flex flex-wrap items-baseline gap-x-2">
              <span class="font-medium">{{ lineTitle(l) }}</span>
              <span v-if="!l.isActive" class="text-xs text-muted-foreground">{{ tr('выключен') }}</span>
              <span class="text-xs text-muted-foreground">— {{ sourceText(l) }}</span>
            </div>
            <div v-if="l.operators.length" class="text-xs text-muted-foreground">
              {{ l.operators.map((o) => o.name).join(', ') }}
            </div>
          </li>
        </ul>
        <p class="text-xs text-muted-foreground"> {{ tr('Операторов линии задают в «Настройки → Каналы». Если у бота их нет, обращения линии получает вся его команда.') }} </p>
      </section>
    </template>
  </div>
</template>
