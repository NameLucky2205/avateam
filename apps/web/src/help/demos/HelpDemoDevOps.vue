<script setup lang="ts">
// Интерактивные мини-экраны для разработки, базы знаний, отчётов, ИИ и настроек:
// dev, knowledge, reports, assistant, settings.

import { ref, watch } from 'vue';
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
import type { HelpDemoId } from '../help-parser';
import HelpDemoShell, { type DemoEvent, type DemoEventTone } from './HelpDemoShell.vue';

const props = defineProps<{ demoId: Extract<HelpDemoId, 'dev' | 'knowledge' | 'reports' | 'assistant' | 'settings'> }>();

const events = ref<DemoEvent[]>([]);
let seq = 0;
function pushEvent(badge: string, tone: DemoEventTone, title: string, detail: string, undo?: string): void {
  events.value = [{ id: ++seq, badge, tone, title, detail, undo }, ...events.value].slice(0, 6);
}

// ── 10. dev: доска спринта, перенос колонки и жучок ──
type DevCol = 'В работе' | 'Проверка QA' | 'Готово';
const devCol = ref<DevCol>('В работе');
const bugSent = ref(false);

function moveDevCard(next: DevCol): void {
  devCol.value = next;
  pushEvent('Доска спринта', next === 'Готово' ? 'success' : 'info', `Задача #452 перенесена в «${next}»`, 'Обновлён прогресс спринта, связанный MR !305 синхронизирован с GitLab.');
}
function sendDemoBug(): void {
  bugSent.value = true;
  pushEvent('Жучок → Разбор', 'warning', 'Багрепорт создан со скриншотом и логом консоли', 'Задача сразу попала во входящий Разбор разработки с привязкой к текущему экрану.');
}

// ── 11. knowledge: пространства и быстрая вставка / и [[ ──
type KbSpace = 'company' | 'helpdesk';
const kbSpace = ref<KbSpace>('company');
const KB_SPACE_OPTS: readonly SegmentedOption<KbSpace>[] = [
  { value: 'company', label: 'База знаний компании' },
  { value: 'helpdesk', label: 'Поддержка' },
];
const insertedBlocks = ref<string[]>(['Регламент согласования договоров (Компания)']);

function onKbSpaceChange(next: KbSpace): void {
  kbSpace.value = next;
  insertedBlocks.value = [
    next === 'helpdesk'
      ? 'Готовый ответ поддержки: «Сбой синхронизации 1С» (Поддержка)'
      : 'Регламент согласования договоров (Компания)',
  ];
  pushEvent(
    'Пространство БЗ',
    'info',
    next === 'helpdesk' ? 'Открыто пространство «База знаний поддержки»' : 'Открыто пространство «База знаний компании»',
    next === 'helpdesk'
      ? 'Статьи поддержки доступны операторам прямо в боковой панели карточки обращения.'
      : 'Внутренние регламенты и инструкции отделов компании.',
  );
}

function insertWikiBlock(snippet: string, label: string): void {
  insertedBlocks.value = [...insertedBlocks.value, snippet];
  pushEvent('Редактор вики', 'success', `Добавлено: ${label}`, 'Заголовки автоматически обновляют правое оглавление, а [[ссылки]] переживают переименование статьи.');
}

// ── 12. reports: сравнение периодов и drill-down ──
const comparePrev = ref(true);
const drilledMonth = ref<string | null>(null);
const subscribed = ref(false);
const BARS = [
  { month: 'Окт', val: 42, prev: 35, pct: 68, records: '14 сделок на 2 840 000 ₽' },
  { month: 'Ноя', val: 51, prev: 44, pct: 82, records: '19 сделок на 3 910 000 ₽' },
  { month: 'Дек', val: 62, prev: 52, pct: 100, records: '24 сделки на 4 850 000 ₽' },
] as const;

function drillBar(bar: (typeof BARS)[number]): void {
  drilledMonth.value = `${bar.month}: ${bar.records}`;
  pushEvent('Drill-down', 'info', `Открыта расшифровка за ${bar.month}`, `${bar.records} — клик по столбцу открывает реальный отфильтрованный список записей.`);
}

// ── 13. assistant: ИИ-ассистент и проверка прав RBAC ──
type DemoRole = 'owner' | 'member';
const demoRole = ref<DemoRole>('owner');
const ROLE_OPTS: readonly SegmentedOption<DemoRole>[] = [
  { value: 'owner', label: 'Роль: Владелец' },
  { value: 'member', label: 'Роль: Сотрудник' },
];
const aiAnswer = ref<{ question: string; text: string; restricted: boolean } | null>(null);
function onDemoRoleChange(next: DemoRole): void {
  demoRole.value = next;
  aiAnswer.value = null;
  pushEvent(
    'Смена роли',
    'info',
    next === 'owner' ? 'Выбрана роль «Владелец» (полный доступ)' : 'Выбрана роль «Сотрудник» (раздел Финансы закрыт)',
    'Предыдущий ответ очищен — задайте вопрос заново, чтобы проверить фильтрацию по правам.',
  );
}

function askAiDemo(question: string, kind: 'tasks' | 'finance'): void {
  if (kind === 'finance' && demoRole.value === 'member') {
    aiAnswer.value = {
      question,
      text: 'Раздел «Финансы» закрыт вашей ролью. Ассистент отвечает только по разделам, к которым у вас есть доступ.',
      restricted: true,
    };
    pushEvent('RBAC-защита', 'warning', 'Ассистент скрыл закрытые финансовые данные', 'ИИ работает под тем же профилем прав, что и веб-интерфейс.');
    return;
  }
  aiAnswer.value = {
    question,
    text: kind === 'finance'
      ? 'Текущая дебиторка — 750 000 ₽ по 2 счетам (СЧ-902 просрочен на 14 дней). Ссылка ведёт прямо в карточку.'
      : 'На сегодня 3 активные задачи: ЗАД-114 (до 18:00), ЗАД-119 (на проверке), ЗАД-122 (сверка 1С).',
    restricted: false,
  };
  pushEvent('Ответ ИИ', 'success', `Сформирован ответ на «${question}»`, 'Ассистент сослался на реальные записи с кликабельными переходами.');
}

// ── 14. settings: тема, плотность и уведомления ──
type DemoTheme = 'light' | 'dark' | 'hc';
const previewCardTheme = ref<DemoTheme>('light');
const DEMO_THEME_OPTS: readonly SegmentedOption<DemoTheme>[] = [
  { value: 'light', label: 'Светлая' },
  { value: 'dark', label: 'Тёмная' },
  { value: 'hc', label: 'Контраст AAA' },
];
const notifyInApp = ref(true);
const notifyTg = ref(true);

function setDemoTheme(t: DemoTheme): void {
  previewCardTheme.value = t;
  const label = t === 'light' ? 'Светлая' : t === 'dark' ? 'Тёмная' : 'Высокая контрастность AAA';
  pushEvent('Оформление', 'success', `Применена тема «${label}»`, 'Сохраняется немедленно в настройках вашего профиля без перезагрузки страницы.');
}

function resetDemo(): void {
  events.value = [];
  devCol.value = 'В работе';
  bugSent.value = false;
  kbSpace.value = 'company';
  insertedBlocks.value = ['Регламент согласования договоров (Компания)'];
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
</script>

<template>
  <!-- 10. dev -->
  <HelpDemoShell
    v-if="demoId === 'dev'"
    title="Доска разработки: движение по колонкам и багрепорт «Жучок»"
    subtitle="Переведите задачу по колонкам спринта или отправьте демо-жучок"
    icon="git-branch"
    hint="Нажмите на колонку статуса задачи #452 или кнопку «Сообщить о проблеме (Жучок)»."
    :events="events"
    @reset="resetDemo"
  >
    <div class="rounded-lg border border-border bg-surface-card p-3 text-xs space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p class="font-semibold text-foreground">#452 · Встроенная F1-справка Team ERP</p>
          <p class="text-[11px] text-muted-foreground">Спринт 18 · GitLab MR !305 · Релиз v0.7</p>
        </div>
        <Badge :variant="devCol === 'Готово' ? 'soft-success' : devCol === 'Проверка QA' ? 'soft-warning' : 'soft-info'" class="text-[10px]">
          {{ devCol }}
        </Badge>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <ButtonGroup aria-label="Колонка доски">
          <Button type="button" variant="outline" size="xs" :selected="devCol === 'В работе'" @click="moveDevCard('В работе')">В работе</Button>
          <Button type="button" variant="outline" size="xs" :selected="devCol === 'Проверка QA'" @click="moveDevCard('Проверка QA')">Проверка QA</Button>
          <Button type="button" variant="outline" size="xs" :selected="devCol === 'Готово'" @click="moveDevCard('Готово')">Готово</Button>
        </ButtonGroup>

        <Button type="button" variant="outline" size="xs" :selected="bugSent" @click="sendDemoBug">
          <GlassIcon name="bug" :size="15" /> {{ bugSent ? 'Жучок в Разборе ✓' : 'Создать жучок' }}
        </Button>
      </div>
    </div>
  </HelpDemoShell>

  <!-- 11. knowledge -->
  <HelpDemoShell
    v-else-if="demoId === 'knowledge'"
    title="Редактор Базы знаний: пространства, /блоки и [[ссылки]]"
    subtitle="Переключите пространство и вставьте блок или вики-ссылку в статью"
    icon="wiki"
    hint="Нажмите «/ Таблица» или «[[ Регламент SLA» — увидите, как пополняется статья и оглавление."
    :events="events"
    @reset="resetDemo"
  >
    <Toolbar variant="default" aria-label="Панель редактора вики">
      <ToolbarGroup>
        <SegmentedControl :model-value="kbSpace" :options="KB_SPACE_OPTS" mode="tab" size="xs" aria-label="Пространство БЗ" @update:model-value="onKbSpaceChange" />
      </ToolbarGroup>
      <ToolbarGroup align="end" class="gap-1.5">
        <Button type="button" variant="outline" size="xs" @click="insertWikiBlock('Таблица сроков согласования (3 столбца)', 'Таблица через /')">
          / Таблица
        </Button>
        <Button type="button" variant="outline" size="xs" @click="insertWikiBlock('Ссылка → [[Регламент SLA и поддержки]]', 'Вики-ссылка [[…]]')">
          [[ Ссылка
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
    title="Конструктор отчётов: сравнение периодов и drill-down"
    subtitle="Включите сравнение периодов или кликните на любой столбец, чтобы провалиться в записи"
    icon="chart"
    hint="Кликните на столбец Окт / Ноя / Дек или переключите «Сравнение периодов»."
    :events="events"
    @reset="resetDemo"
  >
    <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
      <label class="inline-flex cursor-pointer items-center gap-2 text-foreground">
        <Checkbox :model-value="comparePrev" @update:model-value="comparePrev = !comparePrev; pushEvent('Отчёт', 'info', comparePrev ? 'Включено сравнение с прошлым периодом' : 'Сравнение скрыто', 'Разница показывается в цифрах и процентах с ровным выравниванием столбцов.')" />
        Сравнить с прошлым периодом
      </label>
      <Button type="button" variant="outline" size="xs" :selected="subscribed" @click="subscribed = !subscribed; pushEvent('Подписка', 'success', subscribed ? 'Настроена еженедельная рассылка отчёта' : 'Рассылка остановлена', 'Отправленные ранее письма не отзываются.')">
        {{ subscribed ? 'Рассылка активна ✓' : 'Подписаться на рассылку' }}
      </Button>
    </div>

    <div class="grid grid-cols-3 gap-2">
      <Button
        v-for="bar in BARS"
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
          <Badge v-if="comparePrev" variant="soft-success" class="text-[10px]">+{{ Math.round(((bar.val - bar.prev) / bar.prev) * 100) }}%</Badge>
        </div>
        <div class="h-2 w-full overflow-hidden rounded-full bg-muted">
          <div class="h-full rounded-full bg-primary" :style="{ width: `${bar.pct}%` }"></div>
        </div>
        <span class="text-[11px] tabular-nums text-muted-foreground">{{ bar.val }} сделок</span>
      </Button>
    </div>

    <Banner v-if="drilledMonth" tone="info" title="Расшифровка выбранного столбца">
      {{ drilledMonth }}
    </Banner>
  </HelpDemoShell>

  <!-- 13. assistant -->
  <HelpDemoShell
    v-else-if="demoId === 'assistant'"
    title="ИИ-ассистент: быстрые вопросы и соблюдение прав доступа"
    subtitle="Переключите роль между «Владелец» и «Сотрудник» и задайте вопрос про финансы"
    icon="ai"
    hint="Выберите роль «Сотрудник» и нажмите «Сводка по финансам» — увидите, как ИИ соблюдает RBAC."
    :events="events"
    @reset="resetDemo"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <SegmentedControl :model-value="demoRole" :options="ROLE_OPTS" mode="radio" size="xs" aria-label="Роль демо-пользователя" @update:model-value="onDemoRoleChange" />
      <div class="flex flex-wrap gap-1.5">
        <Button type="button" variant="outline" size="xs" @click="askAiDemo('Какие задачи на сегодня?', 'tasks')">
          <Sparkles class="size-3.5" /> Задачи на сегодня
        </Button>
        <Button type="button" variant="outline" size="xs" @click="askAiDemo('Сводка по финансам и дебиторке', 'finance')">
          <Send class="size-3.5" /> Сводка по финансам
        </Button>
      </div>
    </div>

    <Banner
      v-if="aiAnswer"
      :tone="aiAnswer.restricted ? 'warning' : 'info'"
      :title="`Вопрос: ${aiAnswer.question}`"
    >
      {{ aiAnswer.text }}
    </Banner>
  </HelpDemoShell>

  <!-- 14. settings -->
  <HelpDemoShell
    v-else
    title="Настройки профиля: 3 темы, каналы уведомлений и мгновенное сохранение"
    subtitle="Переключите тему превью и каналы уведомлений (В системе / Telegram)"
    icon="settings"
    hint="Покликайте темы оформления и чекбоксы уведомлений — настройки применяются сразу."
    :events="events"
    @reset="resetDemo"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <SegmentedControl :model-value="previewCardTheme" :options="DEMO_THEME_OPTS" mode="radio" size="xs" aria-label="Тема превью" @update:model-value="setDemoTheme" />
      <div class="flex items-center gap-3 text-xs">
        <label class="inline-flex cursor-pointer items-center gap-1.5">
          <Checkbox :model-value="notifyInApp" @update:model-value="notifyInApp = !notifyInApp; pushEvent('Уведомления', 'info', notifyInApp ? 'Внутренние уведомления включены' : 'Внутренние уведомления отключены', 'Изменение сохранено сразу в профиле.')" />
          В системе
        </label>
        <label class="inline-flex cursor-pointer items-center gap-1.5">
          <Checkbox :model-value="notifyTg" @update:model-value="notifyTg = !notifyTg; pushEvent('Telegram', 'info', notifyTg ? 'Дублирование в Telegram включено' : 'Telegram-уведомления отключены', 'Критические просрочки SLA и упоминания приходят в бот мгновенно.')" />
          Telegram
        </label>
      </div>
    </div>

    <div
      class="flex items-center justify-between rounded-lg border p-3 text-xs transition-colors"
      :class="previewCardTheme === 'dark'
        ? 'border-[#343537] bg-[#161616] text-[#edeef1]'
        : previewCardTheme === 'hc'
          ? 'border-2 border-[#0b57d0] bg-white text-black'
          : 'border-[#d5d8de] bg-[#ffffff] text-[#111318]'"
    >
      <div>
        <p class="font-semibold">Предпросмотр интерфейса · {{ previewCardTheme === 'dark' ? 'Тёмная' : previewCardTheme === 'hc' ? 'Высокая контрастность AAA' : 'Светлая' }}</p>
        <p class="text-[11px] opacity-80">Все кнопки, карточки и панели автоматически подстраиваются под выбранную тему.</p>
      </div>
      <ArrowRight class="size-4 shrink-0 opacity-70" />
    </div>
  </HelpDemoShell>
</template>
