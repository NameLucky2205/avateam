<script setup lang="ts">
// Интерактивные мини-экраны для разработки, базы знаний, отчётов, ИИ и настроек:
// dev, knowledge, reports, assistant, settings.

import { computed, ref, watch } from 'vue';
import { getLocale } from '@avateam/shared';
import {
  ArrowRight, Check, GlassIcon, Send, Sparkles,
} from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Checkbox } from '@/components/ui/checkbox';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Toolbar, ToolbarGroup } from '@/components/ui/toolbar';
import { bi } from '../help-i18n';
import type { HelpDemoId } from '../help-parser';
import HelpDemoShell, { type DemoEvent, type DemoEventTone } from './HelpDemoShell.vue';

const props = defineProps<{ demoId: Extract<HelpDemoId, 'dev' | 'knowledge' | 'reports' | 'assistant' | 'settings'> }>();

const locale = computed(() => getLocale());
const isEn = computed(() => locale.value === 'en');
const L = <T>(ru: T, en: T): T => bi(ru, en, locale.value);

const events = ref<DemoEvent[]>([]);
let seq = 0;
function pushEvent(badge: string, tone: DemoEventTone, title: string, detail: string, undo?: string): void {
  events.value = [{ id: ++seq, badge, tone, title, detail, undo }, ...events.value].slice(0, 6);
}

// ── 10. dev: доска спринта, перенос колонки и жучок ──
type DevColKey = 'in_progress' | 'qa' | 'done';
const devCol = ref<DevColKey>('in_progress');
const bugSent = ref(false);

function devColLabel(col: DevColKey): string {
  if (col === 'in_progress') return L('В работе', 'In Progress');
  if (col === 'qa') return L('Проверка QA', 'QA Review');
  return L('Готово', 'Done');
}

function moveDevCard(next: DevColKey): void {
  devCol.value = next;
  const label = devColLabel(next);
  pushEvent(
    L('Доска спринта', 'Sprint Board'),
    next === 'done' ? 'success' : 'info',
    L(`Задача #452 перенесена в «${label}»`, `Issue #452 moved to "${label}"`),
    L(
      'Обновлён прогресс спринта, связанный MR !305 синхронизирован с GitLab.',
      'Sprint progress updated and linked MR !305 synced with GitLab.',
    ),
  );
}
function sendDemoBug(): void {
  bugSent.value = true;
  pushEvent(
    L('Жучок → Разбор', 'Bug Report → Triage'),
    'warning',
    L('Багрепорт создан со скриншотом и логом консоли', 'Bug Report created with screenshot and console log'),
    L(
      'Задача сразу попала во входящий Разбор разработки с привязкой к текущему экрану.',
      'The report landed straight in Development Triage linked to the active screen.',
    ),
  );
}

// ── 11. knowledge: пространства и быстрая вставка / и [[ ──
type KbSpace = 'company' | 'helpdesk';
const kbSpace = ref<KbSpace>('company');
const kbSpaceOpts = computed<readonly SegmentedOption<KbSpace>[]>(() => [
  { value: 'company', label: L('База знаний компании', 'Company Knowledge Base') },
  { value: 'helpdesk', label: L('Поддержка', 'Support') },
]);

const initialKbBlocks = (): string[] => [
  L('Регламент согласования договоров (Компания)', 'Contract Approval Policy (Company)'),
];
const insertedBlocks = ref<string[]>(initialKbBlocks());

function onKbSpaceChange(next: KbSpace): void {
  kbSpace.value = next;
  insertedBlocks.value = [
    next === 'helpdesk'
      ? L('Готовый ответ поддержки: «Сбой синхронизации 1С» (Поддержка)', 'Support Playbook: "1C Sync Troubleshooting" (Support)')
      : L('Регламент согласования договоров (Компания)', 'Contract Approval Policy (Company)'),
  ];
  pushEvent(
    L('Пространство БЗ', 'KB Space'),
    'info',
    next === 'helpdesk'
      ? L('Открыто пространство «База знаний поддержки»', 'Switched to "Support Knowledge Base"')
      : L('Открыто пространство «База знаний компании»', 'Switched to "Company Knowledge Base"'),
    next === 'helpdesk'
      ? L('Статьи поддержки доступны операторам прямо в боковой панели карточки обращения.', 'Support articles are available to agents directly inside the Ticket side panel.')
      : L('Внутренние регламенты и инструкции отделов компании.', 'Internal company policies and department guides.'),
  );
}

function insertWikiBlock(snippet: string, label: string): void {
  insertedBlocks.value = [...insertedBlocks.value, snippet];
  pushEvent(
    L('Редактор вики', 'Wiki Editor'),
    'success',
    L(`Добавлено: ${label}`, `Inserted: ${label}`),
    L(
      'Заголовки автоматически обновляют правое оглавление, а [[ссылки]] переживают переименование статьи.',
      'Headings automatically update the right-hand table of contents, and [[links]] survive article renames.',
    ),
  );
}

// ── 12. reports: сравнение периодов и drill-down ──
const comparePrev = ref(true);
const drilledMonth = ref<string | null>(null);
const subscribed = ref(false);
const bars = computed(() =>
  isEn.value
    ? ([
        { month: 'Oct', val: 42, prev: 35, pct: 68, records: '14 deals totaling $28,400' },
        { month: 'Nov', val: 51, prev: 44, pct: 82, records: '19 deals totaling $39,100' },
        { month: 'Dec', val: 62, prev: 52, pct: 100, records: '24 deals totaling $48,500' },
      ] as const)
    : ([
        { month: 'Окт', val: 42, prev: 35, pct: 68, records: '14 сделок на 2 840 000 ₽' },
        { month: 'Ноя', val: 51, prev: 44, pct: 82, records: '19 сделок на 3 910 000 ₽' },
        { month: 'Дек', val: 62, prev: 52, pct: 100, records: '24 сделки на 4 850 000 ₽' },
      ] as const),
);

function drillBar(bar: { readonly month: string; readonly records: string }): void {
  drilledMonth.value = `${bar.month}: ${bar.records}`;
  pushEvent(
    'Drill-down',
    'info',
    L(`Открыта расшифровка за ${bar.month}`, `Opened breakdown for ${bar.month}`),
    L(
      `${bar.records} — клик по столбцу открывает реальный отфильтрованный список записей.`,
      `${bar.records} — clicking a bar opens the filtered list of underlying records.`,
    ),
  );
}

// ── 13. assistant: ИИ-ассистент и проверка прав RBAC ──
type DemoRole = 'owner' | 'member';
const demoRole = ref<DemoRole>('owner');
const roleOpts = computed<readonly SegmentedOption<DemoRole>[]>(() => [
  { value: 'owner', label: L('Роль: Владелец', 'Role: Owner') },
  { value: 'member', label: L('Роль: Сотрудник', 'Role: Member') },
]);
const aiAnswer = ref<{ question: string; text: string; restricted: boolean } | null>(null);

function onDemoRoleChange(next: DemoRole): void {
  demoRole.value = next;
  aiAnswer.value = null;
  pushEvent(
    L('Смена роли', 'Role Switch'),
    'info',
    next === 'owner'
      ? L('Выбрана роль «Владелец» (полный доступ)', 'Selected role "Owner" (full access)')
      : L('Выбрана роль «Сотрудник» (раздел Финансы закрыт)', 'Selected role "Member" (Finance restricted)'),
    L(
      'Предыдущий ответ очищен — задайте вопрос заново, чтобы проверить фильтрацию по правам.',
      'Previous answer cleared — ask again to verify RBAC enforcement.',
    ),
  );
}

function askAiDemo(question: string, kind: 'tasks' | 'finance'): void {
  if (kind === 'finance' && demoRole.value === 'member') {
    aiAnswer.value = {
      question,
      text: L(
        'Раздел «Финансы» закрыт вашей ролью. Ассистент отвечает только по разделам, к которым у вас есть доступ.',
        'The Finance section is restricted for your role. The AI Assistant only answers using sections you can access.',
      ),
      restricted: true,
    };
    pushEvent(
      L('RBAC-защита', 'RBAC Guard'),
      'warning',
      L('Ассистент скрыл закрытые финансовые данные', 'Assistant withheld restricted Finance data'),
      L(
        'ИИ работает под тем же профилем прав, что и веб-интерфейс.',
        'AI runs under the exact same permission profile as the web UI.',
      ),
    );
    return;
  }
  aiAnswer.value = {
    question,
    text: kind === 'finance'
      ? L(
          'Текущая дебиторка — 750 000 ₽ по 2 счетам (СЧ-902 просрочен на 14 дней). Ссылка ведёт прямо в карточку.',
          'Current receivables total $7,500 across 2 invoices (INV-902 is 14 days overdue). Click to open the record.',
        )
      : L(
          'На сегодня 3 активные задачи: ЗАД-114 (до 18:00), ЗАД-119 (на проверке), ЗАД-122 (сверка 1С).',
          'You have 3 active tasks today: TSK-114 (due 18:00), TSK-119 (in review), TSK-122 (1C reconciliation).',
        ),
    restricted: false,
  };
  pushEvent(
    L('Ответ ИИ', 'AI Response'),
    'success',
    L(`Сформирован ответ на «${question}»`, `Generated answer for "${question}"`),
    L(
      'Ассистент сослался на реальные записи с кликабельными переходами.',
      'The assistant cited live records with direct clickable links.',
    ),
  );
}

// ── 14. settings: тема, плотность и уведомления ──
type DemoTheme = 'light' | 'dark' | 'hc';
const previewCardTheme = ref<DemoTheme>('light');
const demoThemeOpts = computed<readonly SegmentedOption<DemoTheme>[]>(() => [
  { value: 'light', label: L('Светлая', 'Light') },
  { value: 'dark', label: L('Тёмная', 'Dark') },
  { value: 'hc', label: L('Контраст AAA', 'High Contrast AAA') },
]);
const notifyInApp = ref(true);
const notifyTg = ref(true);

function demoThemeLabel(t: DemoTheme): string {
  if (t === 'light') return L('Светлая', 'Light');
  if (t === 'dark') return L('Тёмная', 'Dark');
  return L('Высокая контрастность AAA', 'High Contrast AAA');
}

function setDemoTheme(t: DemoTheme): void {
  previewCardTheme.value = t;
  const label = demoThemeLabel(t);
  pushEvent(
    L('Оформление', 'Appearance'),
    'success',
    L(`Применена тема «${label}»`, `Applied "${label}" theme`),
    L(
      'Сохраняется немедленно в настройках вашего профиля без перезагрузки страницы.',
      'Saved immediately to your profile without reloading the page.',
    ),
  );
}

function resetDemo(): void {
  events.value = [];
  devCol.value = 'in_progress';
  bugSent.value = false;
  kbSpace.value = 'company';
  insertedBlocks.value = initialKbBlocks();
  comparePrev.value = true;
  drilledMonth.value = null;
  subscribed.value = false;
  demoRole.value = 'owner';
  aiAnswer.value = null;
  previewCardTheme.value = 'light';
  notifyInApp.value = true;
  notifyTg.value = true;
}
watch(() => props.demoId, resetDemo);
watch(locale, resetDemo);
</script>

<template>
  <!-- 10. dev -->
  <HelpDemoShell
    v-if="demoId === 'dev'"
    :title="L('Доска разработки: движение по колонкам и багрепорт «Жучок»', 'Development Board: Sprint Columns & Bug Report')"
    :subtitle="L('Переведите задачу по колонкам спринта или отправьте демо-жучок', 'Move an issue across sprint columns or file a demo Bug Report')"
    icon="git-branch"
    :hint="L('Нажмите на колонку статуса задачи #452 или кнопку «Сообщить о проблеме (Жучок)».', 'Click a status column for #452 or click “Create Bug Report”.')"
    :events="events"
    @reset="resetDemo"
  >
    <div class="rounded-lg border border-border bg-surface-card p-3 text-xs space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p class="font-semibold text-foreground">{{ L('#452 · Встроенная F1-справка Team ERP', '#452 · Built-in F1 Help Center') }}</p>
          <p class="text-xs text-muted-foreground">{{ L('Спринт 18 · GitLab MR !305 · Релиз v0.7', 'Sprint 18 · GitLab MR !305 · Release v0.7') }}</p>
        </div>
        <Badge :variant="devCol === 'done' ? 'soft-success' : devCol === 'qa' ? 'soft-warning' : 'soft-info'" class="text-xs">
          {{ devColLabel(devCol) }}
        </Badge>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <ButtonGroup :aria-label="L('Колонка доски', 'Board column')">
          <Button type="button" variant="outline" size="xs" :selected="devCol === 'in_progress'" @click="moveDevCard('in_progress')">{{ devColLabel('in_progress') }}</Button>
          <Button type="button" variant="outline" size="xs" :selected="devCol === 'qa'" @click="moveDevCard('qa')">{{ devColLabel('qa') }}</Button>
          <Button type="button" variant="outline" size="xs" :selected="devCol === 'done'" @click="moveDevCard('done')">{{ devColLabel('done') }}</Button>
        </ButtonGroup>

        <Button type="button" variant="outline" size="xs" :selected="bugSent" @click="sendDemoBug">
          <GlassIcon name="bug" :size="15" /> {{ bugSent ? L('Жучок в Разборе ✓', 'Bug Report in Triage ✓') : L('Создать жучок', 'Create Bug Report') }}
        </Button>
      </div>
    </div>
  </HelpDemoShell>

  <!-- 11. knowledge -->
  <HelpDemoShell
    v-else-if="demoId === 'knowledge'"
    :title="L('Редактор Базы знаний: пространства, /блоки и [[ссылки]]', 'Knowledge Base Editor: Spaces, /blocks & [[links]]')"
    :subtitle="L('Переключите пространство и вставьте блок или вики-ссылку в статью', 'Switch spaces and insert a block or internal wiki link')"
    icon="wiki"
    :hint="L('Нажмите «/ Таблица» или «[[ Регламент SLA» — увидите, как пополняется статья и оглавление.', 'Click “/ Table” or “[[ Link” to see how the article and table of contents update.')"
    :events="events"
    @reset="resetDemo"
  >
    <Toolbar variant="default" :aria-label="L('Панель редактора вики', 'Wiki editor toolbar')">
      <ToolbarGroup>
        <SegmentedControl
          :model-value="kbSpace"
          :options="kbSpaceOpts"
          mode="tab"
          size="xs"
          :aria-label="L('Пространство БЗ', 'Knowledge Base space')"
          @update:model-value="onKbSpaceChange"
        />
      </ToolbarGroup>
      <ToolbarGroup align="end" class="gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="xs"
          @click="insertWikiBlock(L('Таблица сроков согласования (3 столбца)', 'Approval turnaround table (3 columns)'), L('Таблица через /', 'Table via /'))"
        >
          {{ L('/ Таблица', '/ Table') }}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          @click="insertWikiBlock(L('Ссылка → [[Регламент SLA и поддержки]]', 'Link → [[Ticket Triage & SLA Policy]]'), L('Вики-ссылка [[…]]', 'Wiki link [[…]]'))"
        >
          {{ L('[[ Ссылка', '[[ Link') }}
        </Button>
      </ToolbarGroup>
    </Toolbar>

    <div class="space-y-1.5 rounded-lg border border-border bg-surface-card p-3 text-xs">
      <div v-for="(line, i) in insertedBlocks" :key="i" class="flex items-center gap-2 text-foreground">
        <Check class="size-3.5 shrink-0 text-text-accent" />
        <span>{{ line }}</span>
      </div>
    </div>
  </HelpDemoShell>

  <!-- 12. reports -->
  <HelpDemoShell
    v-else-if="demoId === 'reports'"
    :title="L('Конструктор отчётов: сравнение периодов и drill-down', 'Report Builder: Period Comparison & Drill-Down')"
    :subtitle="L('Включите сравнение периодов или кликните на любой столбец, чтобы провалиться в записи', 'Toggle period comparison or click any bar to drill down into records')"
    icon="chart"
    :hint="L('Кликните на столбец Окт / Ноя / Дек или переключите «Сравнение периодов».', 'Click Oct / Nov / Dec or toggle “Compare with previous period”.')"
    :events="events"
    @reset="resetDemo"
  >
    <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
      <label class="inline-flex cursor-pointer items-center gap-2 text-foreground">
        <Checkbox
          :model-value="comparePrev"
          @update:model-value="comparePrev = !comparePrev; pushEvent(L('Отчёт', 'Report'), 'info', comparePrev ? L('Включено сравнение с прошлым периодом', 'Previous-period comparison enabled') : L('Сравнение скрыто', 'Comparison hidden'), L('Разница показывается в цифрах и процентах с ровным выравниванием столбцов.', 'Deltas appear in absolute values and percentages with tabular alignment.'))"
        />
        {{ L('Сравнить с прошлым периодом', 'Compare with previous period') }}
      </label>
      <Button
        type="button"
        variant="outline"
        size="xs"
        :selected="subscribed"
        @click="subscribed = !subscribed; pushEvent(L('Подписка', 'Subscription'), 'success', subscribed ? L('Настроена еженедельная рассылка отчёта', 'Weekly report subscription enabled') : L('Рассылка остановлена', 'Subscription paused'), L('Отправленные ранее письма не отзываются.', 'Previously delivered digests are not recalled.'))"
      >
        {{ subscribed ? L('Рассылка активна ✓', 'Subscribed ✓') : L('Подписаться на рассылку', 'Subscribe to Digest') }}
      </Button>
    </div>

    <div class="grid grid-cols-3 gap-2">
      <Button
        v-for="bar in bars"
        :key="bar.month"
        type="button"
        variant="outline"
        size="sm"
        :selected="drilledMonth?.startsWith(bar.month) ?? false"
        class="h-auto flex-col items-start gap-1.5 p-2.5 text-left font-normal"
        @click="drillBar(bar)"
      >
        <div class="flex w-full items-center justify-between text-xs">
          <span class="font-semibold text-foreground">{{ bar.month }}</span>
          <Badge v-if="comparePrev" variant="soft-success" class="text-xs">+{{ Math.round(((bar.val - bar.prev) / bar.prev) * 100) }}%</Badge>
        </div>
        <div class="h-2 w-full overflow-hidden rounded-full bg-muted">
          <div class="h-full rounded-full bg-primary" :style="{ width: `${bar.pct}%` }"></div>
        </div>
        <span class="text-xs tabular-nums text-muted-foreground">{{ L(`${bar.val} сделок`, `${bar.val} deals`) }}</span>
      </Button>
    </div>

    <Banner v-if="drilledMonth" tone="info" :title="L('Расшифровка выбранного столбца', 'Selected bar breakdown')">
      {{ drilledMonth }}
    </Banner>
  </HelpDemoShell>

  <!-- 13. assistant -->
  <HelpDemoShell
    v-else-if="demoId === 'assistant'"
    :title="L('ИИ-ассистент: быстрые вопросы и соблюдение прав доступа', 'AI Assistant: Quick Queries & RBAC Enforcement')"
    :subtitle="L('Переключите роль между «Владелец» и «Сотрудник» и задайте вопрос про финансы', 'Switch between Owner and Member roles and ask about Finance')"
    icon="ai"
    :hint="L('Выберите роль «Сотрудник» и нажмите «Сводка по финансам» — увидите, как ИИ соблюдает RBAC.', 'Select “Role: Member” and click “Finance summary” to see RBAC protection in action.')"
    :events="events"
    @reset="resetDemo"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <SegmentedControl
        :model-value="demoRole"
        :options="roleOpts"
        mode="radio"
        size="xs"
        :aria-label="L('Роль демо-пользователя', 'Demo user role')"
        @update:model-value="onDemoRoleChange"
      />
      <div class="flex flex-wrap gap-1.5">
        <Button type="button" variant="outline" size="xs" @click="askAiDemo(L('Какие задачи на сегодня?', 'What are my tasks for today?'), 'tasks')">
          <Sparkles class="size-3.5" /> {{ L('Задачи на сегодня', 'Tasks for today') }}
        </Button>
        <Button type="button" variant="outline" size="xs" @click="askAiDemo(L('Сводка по финансам и дебиторке', 'Finance & receivables summary'), 'finance')">
          <Send class="size-3.5" /> {{ L('Сводка по финансам', 'Finance summary') }}
        </Button>
      </div>
    </div>

    <Banner
      v-if="aiAnswer"
      :tone="aiAnswer.restricted ? 'warning' : 'info'"
      :title="L(`Вопрос: ${aiAnswer.question}`, `Question: ${aiAnswer.question}`)"
    >
      {{ aiAnswer.text }}
    </Banner>
  </HelpDemoShell>

  <!-- 14. settings -->
  <HelpDemoShell
    v-else
    :title="L('Настройки профиля: 3 темы, каналы уведомлений и мгновенное сохранение', 'Profile Settings: 3 Themes, Notification Channels & Instant Save')"
    :subtitle="L('Переключите тему превью и каналы уведомлений (В системе / Telegram)', 'Toggle the preview theme and notification channels (In-App / Telegram)')"
    icon="settings"
    :hint="L('Покликайте темы оформления и чекбоксы уведомлений — настройки применяются сразу.', 'Click through the themes and notification toggles — settings apply immediately.')"
    :events="events"
    @reset="resetDemo"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <SegmentedControl
        :model-value="previewCardTheme"
        :options="demoThemeOpts"
        mode="radio"
        size="xs"
        :aria-label="L('Тема превью', 'Preview theme')"
        @update:model-value="setDemoTheme"
      />
      <div class="flex items-center gap-3 text-xs">
        <label class="inline-flex cursor-pointer items-center gap-1.5">
          <Checkbox
            :model-value="notifyInApp"
            @update:model-value="notifyInApp = !notifyInApp; pushEvent(L('Уведомления', 'Notifications'), 'info', notifyInApp ? L('Внутренние уведомления включены', 'In-app notifications enabled') : L('Внутренние уведомления отключены', 'In-app notifications disabled'), L('Изменение сохранено сразу в профиле.', 'Saved immediately to your profile.'))"
          />
          {{ L('В системе', 'In-App') }}
        </label>
        <label class="inline-flex cursor-pointer items-center gap-1.5">
          <Checkbox
            :model-value="notifyTg"
            @update:model-value="notifyTg = !notifyTg; pushEvent('Telegram', 'info', notifyTg ? L('Дублирование в Telegram включено', 'Telegram mirroring enabled') : L('Telegram-уведомления отключены', 'Telegram notifications disabled'), L('Критические просрочки SLA и упоминания приходят в бот мгновенно.', 'Critical SLA warnings and mentions arrive in the bot instantly.'))"
          />
          Telegram
        </label>
      </div>
    </div>

    <div
      class="flex items-center justify-between rounded-lg border p-3 text-xs transition-colors"
      :class="previewCardTheme === 'dark'
        ? 'border-[var(--ds-color-neutral-dark-6)] bg-[var(--ds-color-neutral-dark-2)] text-[var(--ds-color-neutral-dark-12)]'
        : previewCardTheme === 'hc'
          ? 'border-2 border-[var(--ds-raw-high-contrast-accent-solid)] bg-[var(--ds-raw-high-contrast-bg-surface)] text-[var(--ds-raw-high-contrast-text-primary)]'
          : 'border-[var(--ds-color-neutral-light-6)] bg-[var(--ds-raw-light-bg-surface)] text-[var(--ds-color-neutral-light-12)]'"
      data-test="help-settings-theme-preview"
    >
      <div>
        <p class="font-semibold">{{ L('Предпросмотр интерфейса', 'Interface Preview') }} · {{ demoThemeLabel(previewCardTheme) }}</p>
        <p
          class="text-xs"
          :class="previewCardTheme === 'dark'
            ? 'text-[var(--ds-color-neutral-dark-11)]'
            : previewCardTheme === 'hc'
              ? 'text-[var(--ds-raw-high-contrast-text-secondary)]'
              : 'text-[var(--ds-color-neutral-light-11)]'"
        >{{ L('Все кнопки, карточки и панели автоматически подстраиваются под выбранную тему.', 'All buttons, cards, and panels automatically adapt to the selected theme.') }}</p>
      </div>
      <ArrowRight
        class="size-4 shrink-0"
        aria-hidden="true"
        :class="previewCardTheme === 'dark'
          ? 'text-[var(--ds-color-neutral-dark-11)]'
          : previewCardTheme === 'hc'
            ? 'text-[var(--ds-raw-high-contrast-text-secondary)]'
            : 'text-[var(--ds-color-neutral-light-11)]'"
      />
    </div>
  </HelpDemoShell>
</template>
