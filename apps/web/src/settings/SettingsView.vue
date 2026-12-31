<script setup lang="ts">
// Раздел «Настройки» = «Управление аккаунтом» по образцу Планфикса: слева
// группы (Системные настройки / Работа с e-mail / Интеграции / …), справа
// активный экран. Аккаунт-уровневые конструкторы (команды, справочники,
// вебхуки, автоматизации, ИИ-агенты, MCP) живут ЗДЕСЬ отдельными пунктами;
// «Типы объектов» — конструктор метамодели только с настройками типа.
// Каждый экран встречается в списке ровно один раз.
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount, defineAsyncComponent, type Component, type ComponentPublicInstance } from 'vue';
import type { CapabilityKey } from '@avateam/shared';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { reqText } from '../http';
import { useMediaQuery } from '../composables/useMediaQuery';
import { currentUser } from '../auth';
import CapabilityGate from '../edition/CapabilityGate.vue';
import UpgradeNotice from '../edition/UpgradeNotice.vue';
import {
  Mail, SlidersHorizontal, Bell, Palette, Boxes, CalendarDays, ChevronRight, ChevronDown, PanelTop,
  Plug, Sparkles, Zap, Users2, Database, ShieldCheck, Webhook, KeyRound,
  BookOpen, Tags, Tag as TagIcon, FileText, Download, Workflow, AlarmClock, Monitor, MonitorSmartphone, Globe2, AtSign, LifeBuoy, ScrollText, GitBranch, Inbox,
  Search, X,
} from '@/components/icons';
import MailboxesPanel from './panels/MailboxesPanel.vue';
import MailPreferencesPanel from './panels/MailPreferencesPanel.vue';
import CalendarsPanel from './panels/CalendarsPanel.vue';
import AppearancePanel from './panels/AppearancePanel.vue';
import TopBarPanel from './panels/TopBarPanel.vue';
import MacWidgetsPanel from './panels/MacWidgetsPanel.vue';
import SecurityPanel from './panels/SecurityPanel.vue';
import ExportPanel from './panels/ExportPanel.vue';
import TagsPanel from './panels/TagsPanel.vue';
import NotificationSettings from '../NotificationSettings.vue';
import ConstructorsView from '../constructors/ConstructorsView.vue';
import OrganizationPanel from './OrganizationPanel.vue';
import TimezonePanel from './panels/TimezonePanel.vue';
import EmailBindingsPanel from './panels/EmailBindingsPanel.vue';
import HelpdeskPanel from './panels/HelpdeskPanel.vue';
import ChannelsPanel from './panels/ChannelsPanel.vue';
import SessionsPanel from './panels/SessionsPanel.vue';
import { readHash, writeHash, writeHashKeys } from '../records/view-hash';
import { settingsScreenOf } from './template-parts';
import { t } from '@/i18n';

// Тяжёлые конструкторы — лениво: раздел настроек не должен тянуть их в бандл
// того, кто зашёл сменить тему.
const TeamConstructor = defineAsyncComponent(() => import('../constructors/TeamConstructor.vue'));
const TwoFactorPanel = defineAsyncComponent(() => import('./panels/TwoFactorPanel.vue'));
const DirectoryConstructor = defineAsyncComponent(() => import('../constructors/DirectoryConstructor.vue'));
const DataTagConstructor = defineAsyncComponent(() => import('../constructors/DataTagConstructor.vue'));
const AiAgentConstructor = defineAsyncComponent(() => import('../constructors/AiAgentConstructor.vue'));
const McpAccessConstructor = defineAsyncComponent(() => import('../constructors/McpAccessConstructor.vue'));
const McpAdminPanel = defineAsyncComponent(() => import('../constructors/McpAdminPanel.vue'));
const WebhooksConstructor = defineAsyncComponent(() => import('../constructors/WebhooksConstructor.vue'));
const WorkflowsConstructor = defineAsyncComponent(() => import('../workflows/WorkflowsConstructor.vue'));
const PlannersConstructor = defineAsyncComponent(() => import('../constructors/PlannersConstructor.vue'));
const DocumentTemplatesPanel = defineAsyncComponent(() => import('./panels/DocumentTemplatesPanel.vue'));
const DataQualityPanel = defineAsyncComponent(() => import('./panels/DataQualityPanel.vue'));
// Журнал приложения нужен администратору изредка — не тянем его в общий бандл.
const AppLogsPanel = defineAsyncComponent(() => import('./panels/AppLogsPanel.vue'));
const GitReposPanel = defineAsyncComponent(() => import('./panels/GitReposPanel.vue'));
const AiProvidersPanel = defineAsyncComponent(() => import('./panels/AiProvidersPanel.vue'));
const EditionPanel = defineAsyncComponent(() => import('./panels/EditionPanel.vue'));

/** Экран настроек: то, что показывается справа. */
interface Screen {
  key: string;
  label: string;
  hint: string;
  /** Ссылка рядом с подсказкой: адрес в тексте видно, а открыть нельзя. */
  hintLink?: { href: string; label: string };
  icon: Component;
  component: Component;
  /** Опциональная возможность коммерческой редакции: в CE покажет UpgradeNotice. */
  capability?: CapabilityKey;
  full?: boolean; // на всю ширину, без карточки-обёртки (сложные вью)
  /** Дочерний экран сам рисует видимый заголовок — не дублируем шапку сверху. */
  ownHeader?: boolean;
}

/** Пункт навигации: либо сам экран (leaf), либо раскрывающаяся группа экранов. */
interface NavItem {
  key: string;
  label: string;
  icon: Component;
  screen?: Screen;
  children?: Screen[];
}

const scr = (s: Screen): Screen => s;

// ── Экраны ────────────────────────────────────────────────────────────────────

const ORGANIZATION = scr({
  key: 'organization', label: t('Организация'),
  hint: t('Часовой пояс: в нём считаются «сегодня», расписания и время встреч.'),
  icon: Globe2, component: OrganizationPanel,
});
const TIMEZONE = scr({
  key: 'timezone', label: t('Часовой пояс'),
  hint: t('Основной часовой пояс для вашего календаря и приглашений.'),
  icon: Globe2, component: TimezonePanel,
});
const APPEARANCE = scr({
  key: 'appearance', label: t('Тема и цвета'),
  hint: t('Тема (светлая, тёмная, системная, высокий контраст), плотность интерфейса и фирменный цвет.'),
  icon: Palette, component: AppearancePanel,
});
const HOLIDAYS = scr({
  key: 'holidays', label: t('Праздники'),
  hint: t('Оформление к праздникам и событиям компании.'),
  icon: Sparkles, component: defineAsyncComponent(() => import('../holidays/HolidayPanel.vue')),
});
const TOPBAR = scr({
  key: 'topbar', label: t('Верхняя панель'),
  hint: t('Порядок и видимость вкладок разделов в верхней строке.'),
  icon: PanelTop, component: TopBarPanel,
});
const NOTIFICATIONS = scr({
  key: 'notifications', label: t('Уведомления'),
  hint: t('Какие события присылать и куда.'),
  icon: Bell, component: NotificationSettings,
});
const MAC_WIDGETS = scr({
  key: 'mac-widgets', label: t('Виджеты для Mac'),
  hint: t('Задачи и почта на рабочем столе Mac: установка, вход, уведомления о новых задачах.'),
  icon: Monitor, component: MacWidgetsPanel,
});
const MAILBOXES = scr({
  key: 'mail-boxes', label: t('Ящики'),
  hint: t('Подключение почтовых ящиков: приём (IMAP) и отправка (SMTP) — как в почтовом клиенте.'),
  icon: Mail, component: MailboxesPanel,
});
const MAIL_PREFS = scr({
  key: 'mail-prefs', label: t('Параметры'),
  hint: t('Чтение и вид списка, отправка, подпись, автоответ, уведомления почты.'),
  icon: SlidersHorizontal, component: MailPreferencesPanel,
});
const MAIL_BINDINGS = scr({
  key: 'mail-bindings', label: t('Привязки адресов'),
  hint: t('Входящий адрес → запись: переписка по адресу собирается в её ленте.'),
  icon: AtSign, component: EmailBindingsPanel,
});
const CALENDARS = scr({
  key: 'calendars', label: t('Календари'),
  hint: t('Google, Outlook / Microsoft 365, Яндекс, CalDAV и ICS — события видны рядом с задачами.'),
  icon: CalendarDays, component: CalendarsPanel,
});
const WEBHOOKS = scr({
  key: 'webhooks', label: 'Webhooks',
  hint: t('Исходящие уведомления во внешние системы при событиях (HMAC-подпись, ретраи).'),
  icon: Webhook, component: WebhooksConstructor, full: true,
});
const GIT_REPOS = scr({
  key: 'git-repos', label: t('Репозитории Git'),
  hint: t('Связка с GitLab: адрес репозитория для ссылок в задачах, секреты вебхука, журнал событий.'),
  icon: GitBranch, component: GitReposPanel,
});
const MY_MCP = scr({
  key: 'my-mcp', label: t('Мои ИИ-агенты и MCP'),
  hint: t('Личные API-ключи, подключение внешних ИИ-агентов и история их действий.'),
  icon: KeyRound, component: McpAccessConstructor, full: true,
});
const MCP = scr({
  key: 'mcp', label: t('Доступ к API (MCP)'),
  hint: t('Доступ сотрудников и отделов, инструменты, ключи и журнал действий агентов организации.'),
  // Подсказка упоминала «/api/docs» простым текстом: адрес видно, а открыть
  // нельзя — приходилось выделять и копировать руками.
  hintLink: { href: '/api/docs', label: t('Открыть документацию API') },
  icon: KeyRound, component: McpAdminPanel, full: true,
});
const AI_PROVIDERS = scr({
  key: 'ai-providers', label: t('ИИ'),
  hint: t('Провайдеры моделей: YAR_ERP, Pantheon и внешние. Модель по умолчанию, проверка связи.'),
  icon: Sparkles, component: AiProvidersPanel,
});
const AI_AGENTS = scr({
  key: 'ai-agents', label: t('ИИ-агенты'),
  hint: t('Агенты с промптами, базой знаний (RAG) и инструментами.'),
  icon: Sparkles, component: AiAgentConstructor, full: true, ownHeader: true,
});
const WORKFLOWS = scr({
  key: 'workflows', label: t('Сценарии'),
  hint: t('Единые сценарии автоматизации: триггер → шаги (статус, поле, комментарий, HTTP, ИИ, каналы).'),
  icon: Workflow, component: WorkflowsConstructor, full: true, ownHeader: true,
});
const PLANNERS = scr({
  key: 'planners', label: t('Планировщики'),
  hint: t('Автосоздание записей по расписанию.'),
  icon: AlarmClock, component: PlannersConstructor, full: true, ownHeader: true,
});
const CONSTRUCTOR = scr({
  key: 'constructor', label: t('Типы объектов'),
  hint: t('Поля, статусы, кнопки и права типов (метамодель).'),
  icon: Boxes, component: ConstructorsView, full: true, ownHeader: true,
});
const TEAMS = scr({
  key: 'teams', label: t('Команды (отделы)'),
  hint: t('Настройте состав команд и видимость записей для их участников.'),
  icon: Users2, component: TeamConstructor, full: true,
});
const DIRECTORIES = scr({
  key: 'directories', label: t('Справочники'),
  hint: t('Общие списки значений для полей.'),
  icon: BookOpen, component: DirectoryConstructor, full: true,
});
const DATA_TAGS = scr({
  key: 'data-tags', label: t('Метки данных'),
  hint: t('Дополнительный учёт ресурсов и параметров на записях.'),
  icon: Tags, component: DataTagConstructor, full: true,
});
// Один вход для обеих систем шаблонов: договоры Word и печатные формы — части
// одного раздела (жучок №202). Было два пункта рядом, и непонятно, какой нужен.
const DOCUMENTS = scr({
  key: 'documents', label: t('Шаблоны документов'),
  hint: t('Договоры Word с номером, редакциями и сверкой экземпляра клиента — для договоров и сделок; печатные формы с полями записи — КП, акт, письмо.'),
  icon: FileText, component: DocumentTemplatesPanel, full: true,
});
const HELPDESK = scr({
  key: 'helpdesk', label: t('Обращения'),
  hint: t('Как распределять обращения клиентов: общая очередь или автоматически по нагрузке операторов.'),
  icon: LifeBuoy, component: HelpdeskPanel,
});
// Подключения каналов — настройка организации, а не рабочая операция: раньше
// блок прятался под журналом раздела «Каналы» (GitLab #295).
const CHANNELS = scr({
  key: 'channels', label: t('Каналы'),
  hint: t('Боты Telegram, MAX и WhatsApp для обращений, состояние почты и телефонии. Клиент пишет боту — сообщение становится обращением.'),
  icon: Inbox, component: ChannelsPanel, full: true,
});
const EXPORT = scr({
  key: 'export', label: t('Экспорт данных'),
  hint: t('Выгрузка записей любого типа в CSV.'),
  icon: Download, component: ExportPanel,
});
const DATA_QUALITY = scr({
  key: 'data-quality', label: t('Центр качества данных'),
  hint: t('Проверки после переноса: счётчики, записи и массовые исправления с предпросмотром.'),
  icon: Database, component: DataQualityPanel, capability: 'crm.data_quality', full: true, ownHeader: true,
});
const TAGS = scr({
  key: 'tags', label: t('Теги'),
  hint: t('Общие теги задач и сделок: название и цвет; переименование меняет тег во всех записях.'),
  icon: TagIcon, component: TagsPanel,
});
// Свои сессии — у каждого, не только у администратора (жучок №233).
const SESSIONS = scr({
  key: 'sessions', label: t('Активные сессии'),
  hint: t('Где вы сейчас вошли: устройство, IP, время входа и активности. Лишнюю сессию можно завершить.'),
  icon: MonitorSmartphone, component: SessionsPanel,
});
const SECURITY = scr({
  key: 'security', label: t('Безопасность аккаунта'),
  hint: t('Журнал входов и ограничение доступа по IP.'),
  icon: ShieldCheck, component: SecurityPanel,
});
const TWO_FACTOR = scr({
  key: 'two-factor', label: t('Двухфакторный вход'),
  hint: t('Код приложения после пароля и резервные коды на случай потери телефона.'),
  icon: ShieldCheck, component: TwoFactorPanel,
});

const APP_LOGS = scr({
  key: 'app-logs', label: t('Журнал приложения'),
  hint: t('Записи сервера: ошибки, предупреждения, запросы. Хранятся в отдельной базе и переживают выкладку.'),
  icon: ScrollText, component: AppLogsPanel, capability: 'security.app_logs_ui', full: true,
});
const EDITION = scr({
  key: 'edition', label: t('Редакция и лицензия'),
  hint: t('Текущая редакция AVATEAM (Community / Pro / Enterprise), лимиты и статус офлайн-лицензии.'),
  icon: Sparkles, component: EditionPanel,
});

// ── Навигация: группы «Управления аккаунтом» ─────────────────────────────────

/**
 * Настройки разделены на две части.
 *
 * Личные — про себя: тема, вкладки, уведомления, свои ящики и календари. Их
 * должен настраивать каждый, и раньше это было невозможно: раздел целиком
 * открывался только владельцу и администратору, а рядовой сотрудник не мог
 * поменять даже тему (жалоба №26).
 *
 * Платформенные — про весь аккаунт: типы объектов, команды, автоматизации,
 * интеграции, справочники. Их менять вправе владелец и администратор, и это
 * закрыто не только здесь: маршруты конструкторов требуют роль на сервере.
 */
const PERSONAL_NAV: NavItem[] = [
  { key: 'my-two-factor', label: t('Двухфакторный вход'), icon: ShieldCheck, screen: TWO_FACTOR },
  { key: 'my-timezone', label: t('Часовой пояс'), icon: Globe2, screen: TIMEZONE },
  { key: 'appearance-group', label: t('Внешний вид'), icon: Palette, children: [APPEARANCE, TOPBAR, HOLIDAYS] },
  { key: 'my-notifications', label: t('Уведомления'), icon: Bell, screen: NOTIFICATIONS },
  { key: 'my-mail', label: t('Моя почта'), icon: Mail, children: [MAILBOXES, MAIL_PREFS, MAIL_BINDINGS] },
  { key: 'my-calendars', label: t('Мои календари'), icon: CalendarDays, screen: CALENDARS },
  { key: 'my-widgets', label: t('Виджеты для Mac'), icon: Monitor, screen: MAC_WIDGETS },
  { key: MY_MCP.key, label: MY_MCP.label, icon: MY_MCP.icon, screen: MY_MCP },
  { key: 'my-sessions', label: t('Активные сессии'), icon: MonitorSmartphone, screen: SESSIONS },
];

const PLATFORM_NAV: NavItem[] = [
  { key: 'organization', label: t('Организация'), icon: Globe2, screen: ORGANIZATION },
  { key: 'types', label: t('Типы объектов'), icon: Boxes, screen: CONSTRUCTOR },
  { key: 'workspaces', label: TEAMS.label, icon: Users2, screen: TEAMS },
  { key: 'helpdesk', label: t('Обращения'), icon: LifeBuoy, screen: HELPDESK },
  { key: 'channels', label: t('Каналы'), icon: Inbox, screen: CHANNELS },
  { key: 'automation', label: t('Автоматизация'), icon: Zap, children: [WORKFLOWS, PLANNERS] },
  { key: 'integrations', label: t('Интеграции'), icon: Plug, children: [WEBHOOKS, GIT_REPOS, MCP] },
  { key: 'ai', label: 'Team ERP AI', icon: Sparkles, children: [AI_PROVIDERS, AI_AGENTS] },
  { key: 'data', label: t('Данные'), icon: Database, children: [DATA_QUALITY, DIRECTORIES, TAGS, DATA_TAGS, DOCUMENTS, EXPORT] },
  { key: 'security', label: t('Безопасность аккаунта'), icon: ShieldCheck, screen: SECURITY },
  { key: 'app-logs', label: t('Журнал приложения'), icon: ScrollText, screen: APP_LOGS },
  { key: 'edition', label: t('Редакция и лицензия'), icon: Sparkles, screen: EDITION },
];

defineProps<{ adminAvailable?: boolean }>();
const emit = defineEmits<{ 'open-admin': [] }>();

/** Платформенные настройки видны владельцу и администратору. */
const canConfigure = computed<boolean>(() => {
  const r = currentUser.value?.role;
  return r === 'owner' || r === 'admin';
});

/** Навигация группами: у каждой свой заголовок, платформенная — по роли. */
const staff = computed(() => !!currentUser.value && currentUser.value.isStaff !== false);
const canManageMcp = computed(() => canConfigure.value && staff.value
  && (currentUser.value?.role === 'owner' || currentUser.value?.permissionRoleId == null));
const platformItems = computed(() => canManageMcp.value ? PLATFORM_NAV : PLATFORM_NAV.map(item =>
  item.key === 'integrations' ? { ...item, children: item.children?.filter(child => child !== MCP) } : item));
const NAV_GROUPS = computed<Array<{ title: string; items: NavItem[] }>>(() => [
  { title: t('Мои настройки'), items: staff.value ? PERSONAL_NAV : PERSONAL_NAV.filter(item => item.screen !== MY_MCP) },
  ...(canConfigure.value ? [{ title: t('Настройки платформы'), items: platformItems.value }] : []),
]);

const NAV = computed<NavItem[]>(() => NAV_GROUPS.value.flatMap((g) => g.items));

const ALL_SCREENS = computed<Screen[]>(() =>
  NAV.value.flatMap((n) => (n.screen ? [n.screen] : n.children ?? []))
);

const searchQuery = ref('');
const searchInput = ref<HTMLInputElement | null>(null);
const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase());
const shortcutHint = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)
  ? '⌘/'
  : 'Ctrl+/';

function screenMatches(s: Screen, q: string): boolean {
  return (
    s.label.toLowerCase().includes(q)
    || s.hint.toLowerCase().includes(q)
    || s.key.toLowerCase().includes(q)
  );
}

const filteredNavGroups = computed<Array<{ title: string; items: NavItem[] }>>(() => {
  const q = normalizedQuery.value;
  if (!q) return NAV_GROUPS.value;
  return NAV_GROUPS.value
    .map((group) => {
      const items: NavItem[] = [];
      for (const item of group.items) {
        const groupLabelMatch = item.label.toLowerCase().includes(q);
        if (item.screen) {
          if (groupLabelMatch || screenMatches(item.screen, q)) items.push(item);
        } else if (item.children) {
          const matchingChildren = groupLabelMatch
            ? item.children
            : item.children.filter((s) => screenMatches(s, q));
          if (matchingChildren.length > 0) {
            items.push({ ...item, children: matchingChildren });
          }
        }
      }
      return { title: group.title, items };
    })
    .filter((group) => group.items.length > 0);
});

function openFirstSearchMatch(): void {
  if (!normalizedQuery.value) return;
  for (const group of filteredNavGroups.value) {
    for (const item of group.items) {
      const target = item.screen ?? item.children?.[0];
      if (target) {
        openScreen(target.key);
        return;
      }
    }
  }
}

/**
 * Подраздел настроек живёт в адресе.
 *
 * Раньше он держался только в памяти вкладки: обновление страницы возвращало
 * человека в «Внешний вид», а ссылку на нужный подраздел нельзя было ни
 * скинуть коллеге, ни оставить себе в закладке.
 */
// Прежний подраздел «Шаблоны договоров (Word)» — теперь часть «Шаблонов
// документов» (жучок №202): старые ссылки и закладки открывают её же.
function screenFromHash() {
  const screen = readHash('s');
  // Старая ссылка у сотрудника ведёт к его ключам. Управление общей политикой доступно только администраторам.
  return settingsScreenOf(screen === MCP.key && staff.value && !canManageMcp.value ? MY_MCP.key : screen, readHash('tpl'));
}
const opened = screenFromHash();
if (opened.part) writeHash('tpl', opened.part);
if (opened.screen && opened.screen !== readHash('s')) writeHash('s', opened.screen);
const activeKey = ref<string>(opened.screen || APPEARANCE.key);
const active = computed<Screen>(() => ALL_SCREENS.value.find((s) => s.key === activeKey.value) ?? APPEARANCE);

// Раскрытые группы. По умолчанию раскрыта та, где активный экран.
const expanded = ref<Set<string>>(new Set(
  NAV.value.filter((n) => n.children?.some((s) => s.key === activeKey.value)).map((n) => n.key),
));

function ensureGroupExpanded(key: string): void {
  const parent = NAV.value.find((n) => n.children?.some((s) => s.key === key));
  if (parent && !expanded.value.has(parent.key)) {
    expanded.value = new Set([...expanded.value, parent.key]);
  }
}

/** Переключить экран настроек с записью шага истории (чтобы работала кнопка «Назад» браузера). */
function selectScreen(key: string): void {
  if (activeKey.value === key) return;
  activeKey.value = key;
  ensureGroupExpanded(key);
  const targetS = key && key !== APPEARANCE.key ? key : null;
  if (key !== DOCUMENTS.key) {
    writeHashKeys({ s: targetS, tpl: null }, { push: true });
  } else {
    writeHash('s', targetS, { push: true });
  }
}

/** Реакция на «Назад / Вперёд» браузера (popstate / hashchange): читаем адрес без повторного pushState. */
function syncScreenFromHash(): void {
  const view = readHash('view');
  if (view && view !== 'settings') return;
  const next = screenFromHash();
  const target = next.screen || APPEARANCE.key;
  if (activeKey.value !== target) {
    activeKey.value = target;
    ensureGroupExpanded(target);
  }
}

function isExpanded(key: string): boolean {
  return Boolean(normalizedQuery.value) || expanded.value.has(key);
}

// Две колонки помещаются, когда после 240 px меню и отступов форме остаётся 596 px.
const compact = useMediaQuery('(max-width: 895px)');
const showMenu = ref(false);
const nav = ref<HTMLElement | null>(null);
const back = ref<ComponentPublicInstance | null>(null);
watch(compact, () => { showMenu.value = false; });

function onGlobalKeydown(e: KeyboardEvent): void {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.code === 'Slash' || (!e.code && e.key === '/'))) {
    e.preventDefault();
    if (compact.value && !showMenu.value) showMenu.value = true;
    void nextTick(() => {
      searchInput.value?.focus();
      searchInput.value?.select();
    });
  }
}

onMounted(() => {
  window.addEventListener('popstate', syncScreenFromHash);
  window.addEventListener('hashchange', syncScreenFromHash);
  window.addEventListener('keydown', onGlobalKeydown);
});
onBeforeUnmount(() => {
  window.removeEventListener('popstate', syncScreenFromHash);
  window.removeEventListener('hashchange', syncScreenFromHash);
  window.removeEventListener('keydown', onGlobalKeydown);
});

function openMenu(): void {
  showMenu.value = true;
  void nextTick(() => {
    const current = nav.value?.querySelector<HTMLButtonElement>('button[aria-current="page"]');
    (current ?? nav.value?.querySelector('button'))?.focus();
  });
}

function openScreen(key: string): void {
  selectScreen(key);
  if (!compact.value) return;
  showMenu.value = false;
  void nextTick(() => {
    const el = back.value?.$el;
    if (el instanceof HTMLElement) el.focus();
  });
}

/** Клик по пункту: leaf — открыть экран; группа — раскрыть/свернуть. */
function onNavClick(item: NavItem): void {
  if (item.screen) { openScreen(item.screen.key); return; }
  const next = new Set(expanded.value);
  if (next.has(item.key)) next.delete(item.key);
  else {
    next.add(item.key);
    // при раскрытии сразу показываем первый подпункт — меньше кликов
    const first = item.children?.[0];
    if (first && !compact.value) selectScreen(first.key);
  }
  expanded.value = next;
}

const openingHintLink = ref(false);

async function openHintLink(link: { href: string; label: string }): Promise<void> {
  if (openingHintLink.value) return;
  openingHintLink.value = true;
  try {
    const html = await reqText(link.href);
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    const opened = window.open(url, '_blank', 'noopener,noreferrer');
    if (!opened) {
      toast.error(t('Браузер заблокировал открытие вкладки. Разрешите всплывающие окна для этого сайта.'));
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось открыть документацию API'));
  } finally {
    openingHintLink.value = false;
  }
}

const navBtn = 'h-auto w-full justify-start gap-2.5 px-3 py-2 text-left text-sm';
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 gap-5">
    <!-- навигация: группы, подпункты раскрываются под своей группой -->
    <aside v-show="!compact || showMenu" class="shrink-0 overflow-y-auto" :class="compact ? 'w-full' : 'w-60'">
      <div class="relative mb-2 px-1 pt-1">
        <Search class="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <input
          ref="searchInput"
          v-model="searchQuery"
          type="search"
          :placeholder="t('Поиск настроек…')"
          :aria-label="t('Поиск по разделам настроек')"
          class="h-8 w-full rounded-lg border border-control bg-surface-card pl-8 pr-12 text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:focus-ring-field focus-visible:border-focus [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:hidden"
          @keydown.enter.prevent="openFirstSearchMatch"
          @keydown.esc.prevent="searchQuery = ''"
        />
        <Button
          v-if="searchQuery"
          type="button"
          variant="ghost"
          size="icon-xs"
          :aria-label="t('Очистить поиск')"
          class="absolute right-1.5 top-1/2 size-6 -translate-y-1/2 rounded text-muted-foreground hover:text-foreground motion-safe:active:-translate-y-1/2 [&_svg:not(.v5b-glass-icon)]:size-3.5"
          @click="searchQuery = ''"
        >
          <X class="size-3.5" />
        </Button>
        <kbd
          v-else
          aria-hidden="true"
          class="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded border border-border bg-muted/60 px-1 py-0.5 text-xs font-medium leading-none text-muted-foreground sm:inline-flex"
        >{{ shortcutHint }}</kbd>
      </div>
      <nav ref="nav" :aria-label="t('Разделы настроек')" class="space-y-0.5">
        <p v-if="filteredNavGroups.length === 0" class="px-2 py-4 text-center text-xs text-muted-foreground"> {{ t('Ничего не найдено') }} </p>
        <template v-for="(group, gi) in filteredNavGroups" :key="group.title">
          <div
            class="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
            :class="gi === 0 ? 'pt-1' : 'mt-3 border-t border-border pt-3'"
          >{{ group.title }}</div>

          <template v-for="item in group.items" :key="item.key">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              :selected="Boolean(item.screen && activeKey === item.screen.key)"
              :class="[navBtn, 'font-medium']"
              :aria-expanded="item.children ? isExpanded(item.key) : undefined"
              :aria-current="item.screen && activeKey === item.screen.key ? 'page' : undefined"
              @click="onNavClick(item)"
            >
              <component
                v-if="item.children"
                :is="isExpanded(item.key) ? ChevronDown : ChevronRight"
                class="size-4 shrink-0 text-muted-foreground"
              />
              <component
                :is="item.icon"
                class="size-4 shrink-0"
                :class="item.screen && activeKey === item.screen.key ? 'text-text-accent' : 'text-muted-foreground'"
                aria-hidden="true"
              />
              <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
            </Button>

            <!-- подпункты -->
            <div v-if="item.children && isExpanded(item.key)" class="space-y-0.5 pl-4">
              <Button
                v-for="s in item.children"
                :key="s.key"
                type="button"
                variant="ghost"
                size="sm"
                :selected="activeKey === s.key"
                :class="[
                  navBtn, 'py-1.5',
                  activeKey === s.key
                    ? 'font-medium'
                    : 'font-normal text-muted-foreground hover:text-foreground',
                ]"
                :aria-current="activeKey === s.key ? 'page' : undefined"
                @click="openScreen(s.key)"
              >
                <component
                  :is="s.icon"
                  class="size-4 shrink-0"
                  :class="activeKey === s.key ? 'text-text-accent' : 'text-muted-foreground'"
                  aria-hidden="true"
                />
                <span class="min-w-0 flex-1 truncate">{{ s.label }}</span>
              </Button>
            </div>
          </template>
        </template>

      </nav>
      <Button
        v-if="canConfigure && adminAvailable"
        type="button"
        variant="ghost"
        size="sm"
        :class="[navBtn, 'mt-3 border-x-0 border-b-0 border-t border-border font-medium text-primary hover:text-primary']"
        @click="emit('open-admin')"
      >
        <Users2 class="size-4 shrink-0" /> {{ t('Сотрудники и доступы') }} <ChevronRight class="ml-auto size-4 shrink-0" />
      </Button>
    </aside>

    <!-- активный экран -->
    <div v-show="!compact || !showMenu" class="min-w-0 flex-1 overflow-y-auto pb-6">
      <Button
        v-if="compact"
        ref="back"
        type="button"
        variant="ghost"
        size="sm"
        class="mb-2 min-h-10 gap-1 px-2 text-sm text-primary hover:text-primary"
        @click="openMenu"
      >
        <ChevronRight class="size-4 rotate-180" /> {{ t('Назад к разделам настроек') }} </Button>
      <template v-if="active.full">
        <header v-if="!active.ownHeader" class="mb-3">
          <h2 class="flex items-center gap-2.5 text-base font-semibold text-foreground">
            <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <component :is="active.icon" class="size-4" aria-hidden="true" />
            </span>
            {{ active.label }}
          </h2>
          <p class="mt-0.5 text-xs text-muted-foreground">
            {{ active.hint }}
            <Button
              v-if="active.hintLink"
              type="button"
              variant="link"
              size="xs"
              class="inline h-auto min-h-6 px-1 py-0 align-baseline text-xs font-normal"
              :disabled="openingHintLink"
              @click="openHintLink(active.hintLink)"
            >{{ active.hintLink.label }}</Button>
          </p>
        </header>
        <h2 v-else class="sr-only">{{ active.label }}</h2>
        <CapabilityGate v-if="active.capability" :capability="active.capability">
          <component :is="active.component" />
          <template #fallback>
            <UpgradeNotice :capability="active.capability" />
          </template>
        </CapabilityGate>
        <component :is="active.component" v-else />
      </template>
      <section v-else class="max-w-3xl rounded-card border border-border bg-card p-3 shadow-card sm:p-5">
        <header class="mb-4">
          <h2 class="flex items-center gap-2.5 text-base font-semibold text-foreground">
            <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <component :is="active.icon" class="size-4" aria-hidden="true" />
            </span>
            {{ active.label }}
          </h2>
          <p class="mt-0.5 text-xs text-muted-foreground">
            {{ active.hint }}
            <Button
              v-if="active.hintLink"
              type="button"
              variant="link"
              size="xs"
              class="inline h-auto min-h-6 px-1 py-0 align-baseline text-xs font-normal"
              :disabled="openingHintLink"
              @click="openHintLink(active.hintLink)"
            >{{ active.hintLink.label }}</Button>
          </p>
        </header>
        <CapabilityGate v-if="active.capability" :capability="active.capability">
          <component :is="active.component" />
          <template #fallback>
            <UpgradeNotice :capability="active.capability" />
          </template>
        </CapabilityGate>
        <component :is="active.component" v-else />
      </section>
    </div>
  </div>
</template>
