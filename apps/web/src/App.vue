<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch, type ComponentPublicInstance } from 'vue';
import type { DateRange } from './overview/overview-range';
import { api, type HelpdeskKnowledgeAccess, type ObjectTypeLite, type TeamRow, type SavedView } from './api';
import { kbApi, type KbSpace, type KbSpaceInfo } from './api/kb';
import { currentUser, logout, refreshMe, sectionOpen } from './auth';
import UserAvatar from './profile/UserAvatar.vue';
import { activeHoliday, decorations, holidayDialogOpen, useHolidayCalendar } from './holidays/state';
import { useHolidayWelcome } from './holidays/useHolidayWelcome';
const HolidayEffects = defineAsyncComponent(() => import('./holidays/HolidayEffects.vue'));
const WinterLights = defineAsyncComponent(() => import('./holidays/WinterLights.vue'));
const HolidayLoader = defineAsyncComponent(() => import('./holidays/HolidayLoader.vue'));
import TaskScopePicker from './tasks/TaskScopePicker.vue';
import TaskFilterPanel from './tasks/TaskFilterPanel.vue';
import { useMediaQuery } from './composables/useMediaQuery';
import { resetTaskViewScope, setTaskScopeArea } from './tasks/task-view-scope';
watch(() => `${currentUser.value?.id ?? ''}:${currentUser.value?.role ?? ''}`, () => resetTaskViewScope(true), { immediate: true, flush: 'sync' });
import { useActivityPresence } from './use-activity-presence';
import { mailUnread, startMailUnread, stopMailUnread } from './mail/unread-badge';

// Разделы грузятся по требованию: до этого почта, календарь, отчёты, Гант,
// доска и админка скачивались при первом открытии приложения, хотя человек
// заходит в них редко. Боковые панели и список записей остаются статикой —
// они видны сразу, и задержка на подгрузку дала бы мигание пустотой.
const SettingsView = defineAsyncComponent(() => import('./settings/SettingsView.vue'));
const PasswordDialog = defineAsyncComponent(() => import('./settings/PasswordDialog.vue'));
const MyProfileDialog = defineAsyncComponent(() => import('./profile/MyProfileDialog.vue'));
const WhatsNewDialog = defineAsyncComponent(() => import('./whats-new/WhatsNewDialog.vue'));
const AboutView = defineAsyncComponent(() => import('./whats-new/AboutView.vue'));
const HelpCenterView = defineAsyncComponent(() => import('./help/HelpCenterView.vue'));
const HelpDrawer = defineAsyncComponent(() => import('./help/HelpDrawer.vue'));
const UiKitShowcaseView = defineAsyncComponent(() => import('./ui-kit/UiKitShowcaseView.vue'));
const OverviewDashboard = defineAsyncComponent(() => import('./OverviewDashboard.vue'));
const KanbanView = defineAsyncComponent(() => import('./KanbanView.vue'));
const CalendarView = defineAsyncComponent(() => import('./CalendarView.vue'));
const GanttView = defineAsyncComponent(() => import('./GanttView.vue'));
const FunnelReport = defineAsyncComponent(() => import('./FunnelReport.vue'));
const SingularityTasks = defineAsyncComponent(() => import('./tasks/SingularityTasks.vue'));
import { recordOpenPlan } from './record-open-plan';
const ChannelsView = defineAsyncComponent(() => import('./channels/ChannelsView.vue'));
const ChronicleView = defineAsyncComponent(() => import('./ChronicleView.vue'));
const ReportsView = defineAsyncComponent(() => import('./reports/ReportsView.vue'));
const FinanceView = defineAsyncComponent(() => import('./finance/FinanceView.vue'));
import EditionBanner from './edition/EditionBanner.vue';
import UpgradeNotice from './edition/UpgradeNotice.vue';
import { hasCapability } from './edition';
const DocumentWorkflowView = defineAsyncComponent(() => import('./documents/DocumentWorkflowView.vue'));
const MailView = defineAsyncComponent(() => import('./mail/MailView.vue'));
const DevBoardView = defineAsyncComponent(() => import('./dev/DevBoardView.vue'));
const HelpdeskKnowledgeView = defineAsyncComponent(() => import('./helpdesk/HelpdeskKnowledgeView.vue'));
const CalendarGrid = defineAsyncComponent(() => import('./calendar/CalendarGrid.vue'));
const AdminView = defineAsyncComponent(() => import('./admin/AdminView.vue'));
const CommandPalette = defineAsyncComponent(() => import('./CommandPalette.vue'));
import type { PaletteSpecial } from './CommandPalette.vue';
// Карточка записи тянет за собой редакторы (ProseMirror ~180 КБ сжатых) — она
// обязана грузиться по требованию, иначе весь этот вес попадает в первый заход.
const RecordDetailPanel = defineAsyncComponent(() => import('./records/RecordDetailPanel.vue'));
const TrashView = defineAsyncComponent(() => import('./TrashView.vue'));
const AiAskPanel = defineAsyncComponent(() => import('./ai/AiAskPanel.vue'));
const AiAssistantView = defineAsyncComponent(() => import('./ai/AiAssistantView.vue'));
const DevTaskPanel = defineAsyncComponent(() => import('./dev/DevTaskPanel.vue'));
// Список записей (~50 КБ) и окно багрепорта отдельными кусками: вход грузит
// и экран входа, и оболочку, а им ни то ни другое не нужно (аудит 22.10.2026).
const RecordsView = defineAsyncComponent(() => import('./RecordsView.vue'));
const BugReportDialog = defineAsyncComponent(() => import('./bugs/BugReportDialog.vue'));

import { useMail } from './mail/use-mail';
import { isDark, toggleTheme, setThemeMode } from './theme';
import { currentLocale, intlLocale, LOCALE_CHANGED_EVENT, t } from './i18n';
import LanguageSwitcher from './components/LanguageSwitcher.vue';
import { setAccent } from './color-scheme';
import { loadUiPrefs, saveUiPrefs } from './ui-prefs';
import { parseRecordId, pushRecordPath, pushHomePath, homePath, recordPath } from './records/record-link';
import {
  readHash, writeHash, dropSectionHash, dropOtherSectionsHash, prepareHeaderNavigation,
  transitionViewHash, readDeepLinkRecordId, isStandaloneRecordLink,
} from './records/view-hash';
import { setTabTitle } from './tab-title';
import { navOrder, navHidden, navCatalog, navLast, dropGroup, rememberNavLast, applyServerNavPrefs } from './nav-prefs';
import { buildNavGroups, groupOf, groupTarget, pickFallbackNavKey, type NavGroup, type NavGroupKey } from './nav-groups';
import { applyServerBoardPrefs } from './dev/board-prefs-store';
import { defaultFilterIdFor, systemFiltersFor, type DefaultFilterRoleContext, type FilterConditions, type SystemFilter } from './filters';
import { cn } from '@/lib/utils';
import { createLatestGuard } from '@/lib/latest';
import { humanizeError } from '@/lib/human-error';
import { confirmAction } from '@/lib/action-help';
import { clearRecent } from './recent';
import { Banner } from '@/components/ui/banner';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuSeparator, DropdownMenuLabel,
} from '@/components/ui/dropdown-menu';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import {
  ChevronDown, Plus, Trash2, Loader, PanelLeftClose, PanelLeftOpen, SlidersHorizontal, Check,
  GlassIcon, glassIconForKey, type GlassIconName, X,
} from '@/components/icons';
import AppLogo from '@/components/brand/AppLogo.vue';
import { resolveHomeScreen } from './home-screen';
import { useWhatsNew } from './whats-new/use-whats-new';
import { Toaster, toast } from '@/components/ui/sonner';
import GlobalConfirmDialog from '@/components/GlobalConfirmDialog.vue';
import LoginView from './LoginView.vue';
import { captureScreenshot, collectDiagnostics, type BugDiagnostics } from './bugs/bug-capture';
import MailFolders from './mail/MailFolders.vue';
import ChronicleFilters from './chronicle/ChronicleFilters.vue';
import OverviewNav from './overview/OverviewNav.vue';
import { useOverview } from './overview/use-overview';
import NotificationBell, { type NotificationScreen } from './NotificationBell.vue';
import { RAIL_WIDTH_SPEC } from './lib/rail-width';
import { useResizableWidth } from './composables/useResizableWidth';

const types = ref<ObjectTypeLite[]>([]);
const typesLoaded = ref(false);
const teams = ref<TeamRow[]>([]);

/** Восстанавливает сохранённую плотность интерфейса `[data-density="compact"]`. */
function applySavedDensity(): void {
  if (typeof document === 'undefined') return;
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('avateam-density') : null;
    if (saved === 'compact') {
      document.documentElement.dataset.density = 'compact';
    } else {
      delete document.documentElement.dataset.density;
    }
  } catch {
    /* приватный режим — оставляем плотность по умолчанию */
  }
}
applySavedDensity();

type BeforeNavigateGuard = () => Promise<boolean>;
interface BeforeNavigateDetail {
  waitFor(guard: Promise<boolean> | BeforeNavigateGuard): void;
}

let navigateGuardPending = false;

/**
 * Проверяет, разрешён ли SPA-переход между разделами (позволяет редакторам Вики/БЗ
 * перехватить уход с несохранённым текстом через единый GlobalConfirmDialog).
 * Если ни один редактор не требует подтверждения — возвращает синхронный boolean,
 * чтобы обычные переходы не вводили лишний микротаск.
 */
function checkBeforeNavigate(): boolean | Promise<boolean> {
  if (navigateGuardPending) return false;
  const guards: BeforeNavigateGuard[] = [];
  const ev = new CustomEvent<BeforeNavigateDetail>('avateam:before-navigate', {
    cancelable: true,
    detail: {
      waitFor(guard) {
        guards.push(typeof guard === 'function' ? guard : () => guard);
      },
    },
  });
  window.dispatchEvent(ev);
  if (ev.defaultPrevented) return false;
  if (guards.length === 0) return true;
  navigateGuardPending = true;
  return (async () => {
    try {
      for (const guard of guards) {
        if (!(await guard())) return false;
      }
      return true;
    } finally {
      navigateGuardPending = false;
    }
  })();
}
const teamFilter = ref<number | null>(null);
const active = ref<string>('task');
const view = ref<'list' | 'board' | 'tasks' | 'calendar' | 'gantt' | 'report'>('tasks');
const special = ref<'' | ViewSpecial>('');
const error = ref('');
const cmdOpen = ref(false);
/**
 * Запрос «открой статью вики» из палитры.
 *
 * Метка времени нужна не для красоты: одну и ту же статью открывают дважды
 * подряд, а по одному только id watch второй раз не сработал бы.
 */
const wikiOpen = ref<{ id: number; at: number } | null>(null);

async function openWikiPage(id: number, space: 'wiki' | 'helpdesk' = 'wiki'): Promise<void> {
  if (!isStaffSession.value) return;
  if (special.value !== 'knowledge') {
    const allowed = checkBeforeNavigate();
    if (allowed === false) return;
    if (allowed !== true && !(await allowed)) return;
  }
  if (!knowledgeAccess.value || knowledgeSpaces.value.length === 0) void loadKnowledgeAccess();
  dropGlobalCard();
  writeHash('view', 'knowledge', { push: true });
  dropOtherSectionsHash('knowledge');
  writeHash('space', space);
  writeHash('article', String(id));
  writeHash('rec', null);
  knowledgeSpace.value = space;
  knowledgeArticleId.value = id;
  special.value = 'knowledge';
  globalDetailId.value = null;
}

/**
 * Из окна сделки — сразу в конструктор шаблонов документов. Подраздел настроек
 * живёт в адресе (`s=`), и экран настроек читает его при открытии.
 */
function openDocumentTemplates(): void {
  writeHash('s', 'documents');
  selectSpecial('settings');
}

/*
 * Разделы, не поместившиеся в строку.
 *
 * В окне 1792 px в панель влезало девять вкладок из четырнадцати, полоса
 * прокрутки не рисовалась — и «Календарь», «Хроника», «Отчёты», «Админ»
 * выглядели так, будто их нет. Считаем, что за краем, и показываем кнопкой.
 * С группами (22.11.2026) за край уезжают уже группы — на узком окне, 1000 px.
 */
const navBarRef = ref<HTMLElement | null>(null);
const hiddenGroupKeys = ref<string[]>([]);
const openNavMenuKey = ref<NavGroupKey | null>(null);
const overflowMenuOpen = ref(false);
const avatarMenuOpen = ref(false);
const notifBellRef = ref<InstanceType<typeof NotificationBell> | null>(null);

function dismissHeaderPopovers(): void {
  openNavMenuKey.value = null;
  overflowMenuOpen.value = false;
  avatarMenuOpen.value = false;
  notifBellRef.value?.close();
}

/** Группы, уехавшие за край панели, — в порядке самой панели. */
const hiddenGroups = computed(() => {
  const set = new Set(hiddenGroupKeys.value);
  return navGroups.value.filter((g) => set.has(g.key));
});

/** Сумма непрочитанных счётчиков по всем скрытым в «Ещё» группам. */
const hiddenGroupsBadge = computed(() =>
  hiddenGroups.value.reduce((sum, g) => sum + groupBadge(g), 0),
);

function measureNavOverflow(): void {
  const bar = navBarRef.value;
  if (!bar) { hiddenGroupKeys.value = []; return; }
  const box = bar.getBoundingClientRect();
  const hidden: string[] = [];
  for (const el of bar.querySelectorAll<HTMLElement>('[data-nav-key]')) {
    const r = el.getBoundingClientRect();
    // Группа считается спрятанной, если её правый край выходит за панель.
    if (r.right > box.right + 1 || r.left < box.left - 1) hidden.push(el.dataset.navKey ?? '');
  }
  const next = hidden.filter(Boolean);
  if (next.join() !== hiddenGroupKeys.value.join()) hiddenGroupKeys.value = next;
}

/*
 * Строка разделов сужается не только с окном: её ужимает сама кнопка «Ещё»,
 * когда появляется, и инструменты справа, которые есть не на каждом экране
 * (выбор задач в календаре и «Разработке»). По одному событию resize окна
 * «Документы» оставались обрезанными наполовину и в «Ещё» не попадали
 * (замер на 1024 px, 22.11.2026). Следим за размером самой строки.
 */
watch(navBarRef, (bar, _old, onCleanup) => {
  if (!bar || typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(() => measureNavOverflow());
  observer.observe(bar);
  onCleanup(() => observer.disconnect());
});
const passwordOpen = ref(false);
const profileOpen = ref(false);
// «Что нового» после обновления: само — по решению сервера, иначе из меню пользователя.
const whatsNew = useWhatsNew();
const checkingNews = ref(false);
/** «Что нового» из меню: есть невиденное — окно, нет — страница «О программе». */
function openWhatsNewFromMenu(): void {
  if (whatsNew.hasUnseen.value) whatsNew.openFromMenu();
  else selectSpecial('about');
}
/** «Все версии» в окне: окно закрывается (просмотрено), открывается «О программе». */
function openAboutFromWhatsNew(): void {
  void whatsNew.close();
  selectSpecial('about');
}
/** «Справка (F1)» в окне «Что нового»: открывает Справочный центр. */
function openHelpFromWhatsNew(): void {
  void whatsNew.close();
  expandHelpToFullScreen('getting-started');
}

// Встроенная справка Team ERP (F1 / кнопка «?»): правая панель поверх экрана + полный экран #view=help.
const helpOpen = ref(false);
/** Односторонний замок: не грузим чанк HelpDrawer и help/*.md, пока пользователь ни разу не открыл справку. */
const helpDrawerMounted = ref(false);
const helpTopic = ref<string | null>(readHash('view') === 'help' ? readHash('topic') : null);
function isHelpSectionOpen(key: string): boolean {
  if (key === 'finance') return canFinance.value;
  if (key === 'knowledge') return canOpenKnowledge.value;
  if (key === 'admin') return canConfigure.value && sectionOpen('admin');
  return sectionOpen(key);
}
function canOpenHelpScreen(screenKey: string): boolean {
  if (screenKey.startsWith('type:')) {
    const typeKey = screenKey.slice('type:'.length);
    return types.value.some((t) => t.key === typeKey);
  }
  if (screenKey === 'knowledge') return canOpenKnowledge.value;
  if (screenKey === 'finance') return canFinance.value;
  if ((VIEW_SPECIALS as readonly string[]).includes(screenKey)) {
    return canAccessSpecial(screenKey as ViewSpecial);
  }
  return false;
}
function toggleHelpDrawer(topic?: string | null): void {
  if (special.value === 'help') {
    helpOpen.value = false;
    document.querySelector<HTMLInputElement>('[data-test="help-center-search"]')?.focus();
    return;
  }
  if (topic) {
    aiAskOpen.value = false;
    helpTopic.value = topic;
    helpDrawerMounted.value = true;
    helpOpen.value = true;
    return;
  }
  if (!helpOpen.value) {
    aiAskOpen.value = false;
    helpTopic.value = null;
    helpDrawerMounted.value = true;
  }
  helpOpen.value = !helpOpen.value;
}
async function expandHelpToFullScreen(slug: string): Promise<void> {
  helpOpen.value = false;
  helpTopic.value = slug;
  if (!(await selectSpecial('help'))) return;
  if (special.value !== 'help') return;
  dropOtherSectionsHash('help');
  writeHash('topic', slug);
}
function onHelpTopicChange(slug: string): void {
  helpTopic.value = slug;
  writeHash('topic', slug);
}
function openScreenFromHelp(screenKey: string): void {
  if (!canOpenHelpScreen(screenKey)) return;
  if (screenKey.startsWith('type:')) {
    void selectType(screenKey.slice('type:'.length));
    return;
  }
  if (screenKey === 'knowledge') {
    if (canOpenKnowledge.value) openKnowledge();
    return;
  }
  if ((VIEW_SPECIALS as readonly string[]).includes(screenKey)) {
    selectSpecial(screenKey as ViewSpecial);
  }
}
watch(helpOpen, (open) => {
  if (open) helpDrawerMounted.value = true;
  if (open && special.value === 'help') helpOpen.value = false;
});
const aiAskOpen = ref(false);
function toggleAiAsk(): void {
  if (special.value === 'assistant') {
    aiAskOpen.value = false;
    document.querySelector<HTMLTextAreaElement>('main textarea')?.focus();
    return;
  }
  if (!aiAskOpen.value) helpOpen.value = false;
  aiAskOpen.value = !aiAskOpen.value;
}
watch(aiAskOpen, (open) => {
  if (open && special.value === 'assistant') aiAskOpen.value = false;
});
watch([cmdOpen, helpOpen, aiAskOpen], ([cmd, help, ai]) => {
  if (cmd || help || ai) dismissHeaderPopovers();
});

/**
 * Раскладка рабочей области.
 *
 * «Разработка» и почта сами распоряжаются своей высотой: у доски прокручивается
 * колонка, а не страница. Раньше главная область была обычным блоком, доска
 * вытягивалась во всю высоту содержимого (замеряли: колонка 58 814 пикселей),
 * и колесо над колонкой прокручивало весь экран.
 */
const mainAreaClass = computed<string>(() => {
  if (special.value === 'documents') return 'min-h-0 flex-1 overflow-hidden';
  if (special.value === 'mail') return 'min-h-0 flex-1 overflow-hidden p-3';
  if (special.value === 'dev') return 'flex min-w-0 min-h-0 flex-1 flex-col overflow-hidden px-3 py-3 sm:px-5 sm:py-4';
  if (special.value === 'knowledge' || special.value === 'settings') return 'flex min-w-0 min-h-0 flex-1 flex-col overflow-hidden px-3 py-3 sm:px-5 sm:py-4';
  if (special.value === 'ui-kit' || special.value === 'help') return 'flex min-w-0 min-h-0 flex-1 flex-col overflow-hidden';
  if (isListSurface.value) return 'min-h-0 flex-1 overflow-hidden';
  return 'flex-1 overflow-y-auto px-5 py-4';
});

// Глобальная карточка записи: открывается из палитры/недавних/поиска поверх любого экрана.
const globalDetailId = ref<number | null>(null);
const globalDetailOpen = ref(false);
const recordPanel = ref<'standard' | 'development'>('standard');
const showDevRecordPanel = computed(() => special.value === 'dev' || recordPanel.value === 'development');
const recordOpenGuard = createLatestGuard();
const openingRecord = ref(false);

function cancelRecordOpen(): void {
  recordOpenGuard.invalidate();
  openingRecord.value = false;
}

useActivityPresence(() => ({ view: special.value || active.value, recordId: globalDetailOpen.value ? globalDetailId.value : null }));
// fromUrl=true — открытие пришло из адресной строки (deep-link / back-forward),
// тогда сам URL уже корректен и пушить его повторно не нужно (защита от циклов).
/**
 * Открыть запись на всю рабочую область (кроме левого меню фильтров).
 *
 * Раньше карточка всплывала поверх текущего раздела: по ссылке /record/<id>
 * человек попадал в «Задачи», а сверху висел договор — и слева были фильтры
 * задач. Теперь раздел переключается на тип самой записи, поэтому и фильтры
 * слева относятся к ней.
 */
/**
 * Переход из карточки записи к самому письму: раздел «Почта», нужная папка,
 * открытая ветка и, если попросили, сразу форма ответа. Ради этого 360 и делали —
 * иначе письмо приходится разыскивать в почте руками.
 */
async function openMailMessage(payload: { messageId: number; reply: boolean }): Promise<void> {
  closeGlobalCard();
  if (!(await selectSpecial('mail'))) return;
  await nextTick();
  try {
    await useMail().openMessageById(payload.messageId, { reply: payload.reply });
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось открыть письмо'));
  }
}

function openRecord(
  id: number, typeKey: string, fromUrl = false, keepSection = false,
  panel: typeof recordPanel.value = 'standard',
  /** Запись не для «Разработки» (обращение, контакт): уйти из раздела к её типу. */
  leaveDevSection = false,
): void {
  const ticket = recordOpenGuard.begin();
  openingRecord.value = false;
  // Запоминаем экран только при первом открытии: переход между записями внутри
  // карточки не должен затирать точку возврата.
  if (!globalDetailOpen.value) {
    const openRec = readHash('rec');
    prevScreen = fromUrl ? null : {
      special: special.value, active: active.value, view: view.value, filterId: activeFilterId.value,
      recordId: openRec && /^\d+$/.test(openRec) && Number(openRec) !== id ? Number(openRec) : null,
    };
  }
  globalDetailId.value = id;
  recordPanel.value = panel;
  if (panel === 'development') {
    keepSection = true;
    devFullCard.value = false;
    writeHash('rec', null);
  }
  globalDetailOpen.value = true;
  // keepSection: карточка открывается поверх текущего раздела («Разработка»),
  // не утаскивая человека в «Задачи», — закрытие возвращает ровно туда же.
  // В «Разработке» это касается и открытия по ссылке (перезагрузка с открытой
  // карточкой): hash уже вернул раздел, и сбрасывать его в «Задачи» нельзя.
  if (special.value === 'dev' && !leaveDevSection) keepSection = true;
  if (!keepSection) {
    // Открытая в списке прежнего раздела карточка не должна восстановиться
    // в новом разделе: её номер в адресе (rec=) — это запись другого типа.
    writeHash('rec', null);
    if (typeKey) switchSectionForRecord(typeKey);
    else void syncSectionToRecord(id, ticket);
  }
  if (!fromUrl) {
    pushRecordPath(id);
  } else if (parseRecordId() !== id) {
    // Нормализуем standalone deep-link (/?rec=123, /#rec=123) к /record/<id>,
    // чтобы обновление страницы (F5) не теряло открытую карточку.
    writeHash('rec', null);
    const hash = window.location.hash;
    window.history.replaceState({ record: id }, '', `${recordPath(id)}${hash && hash !== '#' ? hash : ''}`);
    window.dispatchEvent(new Event('avateam:navigation'));
  }
  // Пока запись не загрузилась, в заголовке хотя бы её номер: это уже адрес,
  // по которому вкладку можно узнать.
  setTabTitle(`#${id}`);
}

/** Уведомление и прямая ссылка знают id, а размещение задачи приходит из карточки. */
async function openRecordById(id: number, fromUrl = false): Promise<void> {
  const inDevSection = special.value === 'dev';
  const ticket = recordOpenGuard.begin();
  const userId = currentUser.value?.id;
  openingRecord.value = true;
  const record = await api.record(id).catch(() => null);
  if (!recordOpenGuard.isCurrent(ticket)) return;
  openingRecord.value = false;
  if (currentUser.value?.id !== userId) return;

  // Карточка разработки — только для задач: обращение или контакт по ссылке из
  // «Разработки» открываются своей карточкой (record-open-plan.ts).
  const plan = recordOpenPlan({ inDevSection, devSectionOpen: sectionOpen('dev'), record });
  if (plan.panel === 'dev-section') {
    devFullCard.value = false;
    openRecord(id, '', fromUrl, true);
  } else if (plan.panel === 'development') {
    openRecord(id, 'task', fromUrl, true, 'development');
  } else {
    openRecord(id, plan.typeKey, fromUrl, plan.keepSection, 'standard', inDevSection && !plan.keepSection);
  }
}

/**
 * Переключить раздел под открытую запись.
 *
 * Смена раздела здесь — часть открытия карточки, а не уход из неё. Watcher на
 * `special` (ниже) закрывает карточку при переходе шапкой; отличить одно от
 * другого он может только по этому флагу. Без него «открыть контакт» из письма
 * открывал карточку и тут же её закрывал: раздел уезжал с «Почты» на «Контакт»,
 * и человек оставался в списке контактов вместо самого контакта.
 */
let sectionChangeForRecord = false;

function switchSectionForRecord(typeKey: string): void {
  sectionChangeForRecord = true;
  void selectType(typeKey);
  void nextTick(() => { sectionChangeForRecord = false; });
}

/** Переключить раздел на тип открытой записи — чтобы слева были её фильтры. */
async function syncSectionToRecord(id: number, ticket: number): Promise<void> {
  try {
    const rec = await api.record(id);
    if (recordOpenGuard.isCurrent(ticket) && rec?.objectTypeKey) switchSectionForRecord(rec.objectTypeKey);
  } catch {
    // Не удалось определить тип — остаёмся в текущем разделе, карточка всё равно откроется.
  }
}

// Закрытие глобальной карточки. fromUrl=true — закрытие вызвано переходом по
// истории (popstate), URL уже корректен; иначе возвращаем путь на корень.
/**
 * Экран, открытый до карточки: раздел, представление и выбранный фильтр.
 * Запоминаем именно его, а не полагаемся на историю браузера: если запись
 * открыли первой (по ссылке из письма), «назад» увело бы из приложения.
 */
type ViewKey = typeof view.value;
/*
 * recordId — запись, открытая в разделе, из которой ушли по связи. «Назад»
 * возвращает в неё, а не в пустой раздел: из сделки открыли контрагента —
 * закрыли — снова сделка (жучок №198).
 */
let prevScreen: {
  special: typeof special.value; active: string; view: ViewKey; filterId: string; recordId: number | null;
} | null = null;

/**
 * Закрыть карточку и вернуться на предыдущий экран. На главную не отправляем
 * никогда: если предыдущего экрана нет (открыли по прямой ссылке), остаёмся в
 * разделе самой записи — он уже переключён на её тип.
 */
function closeGlobalCard(fromUrl = false): void {
  cancelRecordOpen();
  const restoreTarget = previouslyFocused;
  previouslyFocused = null;
  globalDetailOpen.value = false;
  recordPanel.value = 'standard';
  /*
   * Вкладка карточки живёт в адресе, пока карточка открыта.
   *
   * После закрытия ключ `tab` оставался в хэше и ехал дальше по всем экранам:
   * ссылка на список тащила за собой «tab=changes» от чужой записи, а следующая
   * открытая карточка молча открывалась на этой вкладке.
   */
  writeHash('tab', null);
  /*
   * И номер записи тоже. Карточка, открытая по ссылке с rec=, оставляла его в
   * адресе: переход в «Почту» давал «#view=mail&rec=<задача>», и обновление
   * страницы открывало задачу поверх почты (жучок №116, п. 7).
   */
  writeHash('rec', null);
  if (prevScreen) {
    suppressNextHistoryPush();
    special.value = prevScreen.special === 'finance' && !canFinance.value ? '' : prevScreen.special;
    active.value = prevScreen.active;
    view.value = prevScreen.view;
    activeFilterId.value = prevScreen.filterId;
    // Список раздела при монтировании открывает карточку по rec= из адреса.
    if (prevScreen.recordId != null) writeHash('rec', String(prevScreen.recordId));
    prevScreen = null;
  }
  syncSectionTitle();
  if (!fromUrl) pushHomePath();
  if (restoreTarget) {
    void nextTick(() => {
      if (!globalDetailOpen.value && restoreTarget.isConnected) restoreTarget.focus?.();
    });
  }
}

// Синхронизация карточки с адресной строкой: /record/<id> ↔ открытая карточка.
/**
 * Привести экран к адресу: раздел из хэша, карточка из пути.
 *
 * «Назад» возвращал только карточку и не трогал раздел: в адресе оставалось
 * «/record/58508#view=mail», а на экране был совсем другой раздел — путь и хэш
 * расходились, и человек видел не то, куда вернулся. Раздел применяем первым,
 * иначе открытие карточки успеет подобрать его по типу записи.
 */
/** Id записи из прямой ссылки: `/record/<id>`, `/?rec=<id>` или `/#rec=<id>` (без `view=`). */
function urlDeepLinkRecordId(): number | null {
  return parseRecordId() ?? (isStandaloneRecordLink() ? readDeepLinkRecordId() : null);
}

function syncCardFromUrl(): void {
  cancelRecordOpen();
  const id = urlDeepLinkRecordId();
  if (id == null || readHash('view') != null) {
    sectionChangeForRecord = true;
    applyViewHash();
    void nextTick(() => { sectionChangeForRecord = false; });
  }

  if (id != null) void openRecordById(id, true);
  else if (globalDetailOpen.value) closeGlobalCard(true);
}

// ── состояние фильтров (планировщиков) ──
const savedViews = ref<SavedView[]>([]);
const activeFilterId = ref<string>('all'); // системный id или `saved:<id>`
const filterExplicitlySelected = ref(false);
const saveDialogOpen = ref(false);
const saveName = ref('');

function currentRoleFilterContext(): DefaultFilterRoleContext {
  const roleKey = currentUser.value?.permissionRoleKey ?? null;
  const roleName = currentUser.value?.permissionRoleName ?? null;
  return {
    roleKey,
    roleName,
    isDev: roleKey === 'dev-role',
    isSupportL1: roleKey === 'support-l1',
    isSupportL2: roleKey === 'support-l2',
  };
}

function defaultFilterForType(key: string): string {
  return defaultFilterIdFor(key, currentRoleFilterContext());
}

watch(
  () => [currentUser.value?.permissionRoleKey, currentUser.value?.permissionRoleName] as const,
  () => {
    if (!special.value && active.value === 'ticket' && !filterExplicitlySelected.value) {
      activeFilterId.value = defaultFilterForType('ticket');
    }
  },
);

const canFinance = computed(() => sectionOpen('finance'));
const canConfigure = computed(() => {
  const r = currentUser.value?.role;
  return r === 'owner' || r === 'admin';
});
const isStaffSession = computed(() => !!currentUser.value && currentUser.value.isStaff !== false);
const knowledgeSpaces = ref<KbSpaceInfo[]>([]);
const knowledgeSpace = ref<KbSpace | null>(null);
const knowledgeAccess = ref<HelpdeskKnowledgeAccess | null>(null);
const knowledgeAccessError = ref('');
const knowledgeArticleId = ref<number | null>(null);
const holidayStaffId = computed(() => isStaffSession.value ? currentUser.value?.id ?? null : null);
useHolidayCalendar(holidayStaffId);
useHolidayWelcome(holidayStaffId, computed(() =>
  checkingNews.value || whatsNew.open.value || profileOpen.value || passwordOpen.value,
));
const canOpenKnowledge = computed(() =>
  isStaffSession.value && (
    knowledgeSpaces.value.some((s) => s.canRead)
    || knowledgeAccess.value?.canRead === true
  ),
);
const onTicketScreen = computed(() => !special.value && active.value === 'ticket');
let knowledgeAccessRequest = 0;

async function loadKnowledgeAccess(): Promise<void> {
  if (!isStaffSession.value) return;
  const request = ++knowledgeAccessRequest;
  knowledgeAccessError.value = '';
  try {
    const [spacesRes, accessRes] = await Promise.allSettled([
      kbApi.spaces(),
      api.helpdeskKnowledge.access(),
    ]);
    if (request !== knowledgeAccessRequest) return;
    if (spacesRes.status === 'fulfilled') {
      knowledgeSpaces.value = spacesRes.value.spaces ?? [];
    }
    if (accessRes.status === 'fulfilled') {
      knowledgeAccess.value = accessRes.value;
    } else if (spacesRes.status === 'rejected') {
      knowledgeSpaces.value = [];
      knowledgeAccess.value = null;
      const err = spacesRes.reason ?? accessRes.reason;
      knowledgeAccessError.value = err instanceof Error ? err.message : t('Не удалось проверить доступ к базе знаний');
    }
  } catch (e) {
    if (request === knowledgeAccessRequest) {
      knowledgeSpaces.value = [];
      knowledgeAccess.value = null;
      knowledgeAccessError.value = e instanceof Error ? e.message : t('Не удалось проверить доступ к базе знаний');
    }
  }
}

function updateKnowledgeAccess(access: HelpdeskKnowledgeAccess): void {
  if (!isStaffSession.value) return;
  knowledgeAccessRequest += 1;
  knowledgeAccessError.value = '';
  knowledgeAccess.value = access;
  if (knowledgeSpaces.value.length > 0) {
    knowledgeSpaces.value = knowledgeSpaces.value.map((s) =>
      s.key === 'helpdesk' ? { ...s, canRead: access.canRead, canManage: access.canManage } : s,
    );
  }
}

function onKnowledgeVisibilityChange(): void {
  if (document.visibilityState === 'visible') void loadKnowledgeAccess();
}

async function openKnowledge(): Promise<boolean> {
  if (!canOpenKnowledge.value || special.value === 'knowledge') return false;
  if (!(await selectSpecial('knowledge'))) return false;
  if (currentScreenKey() !== 'knowledge') return false;
  dropGlobalCard();
  writeHash('view', 'knowledge', { push: true });
  dropOtherSectionsHash('knowledge');
  writeHash('rec', null);
  return true;
}

async function returnToTickets(): Promise<void> {
  if (active.value === 'ticket') {
    if (special.value !== '') {
      const allowed = checkBeforeNavigate();
      if (allowed === false) return;
      if (allowed !== true && !(await allowed)) return;
    }
    special.value = '';
  } else {
    await selectType('ticket');
  }
}

const showWorkspace = computed(() => teams.value.length > 1);
const TEAM_FILTER_UNSUPPORTED: ReadonlySet<ViewSpecial> = new Set([
  'chronicle', 'documents', 'mail', 'dev', 'finance', 'reports', 'knowledge', 'settings', 'admin',
  'assistant', 'trash', 'help', 'about', 'ui-kit',
]);
const teamFilterDisabled = computed(() => special.value !== '' && TEAM_FILTER_UNSUPPORTED.has(special.value));
const teamFilterHint = computed(() => (
  teamFilterDisabled.value
    ? t('Фильтр команды не применяется в этом разделе')
    : t('Фильтр по команде')
));

const teamFilterStr = computed(() => (teamFilter.value == null ? 'all' : String(teamFilter.value)));
const selectedTeamLabel = computed(() => (
  teamFilter.value == null
    ? t('Все команды')
    : teams.value.find((t) => t.id === teamFilter.value)?.name ?? t('Все команды')
));
const teamFilterTooltip = computed(() => (
  teamFilterDisabled.value
    ? teamFilterHint.value
    : `${teamFilterHint.value}: ${selectedTeamLabel.value}`
));
function setTeamFilter(v: unknown): void {
  teamFilter.value = v === 'all' || v == null ? null : Number(v);
  // Область видимости — часть рабочего места: после обновления вкладки она
  // слетала на «Все команды», и человек до следующей правки смотрел чужие данные.
  saveUiPrefs({ teamId: teamFilter.value });
}

// Сохраняем значок, заданный в конструкторе типа, даже для пользовательских разделов.
const ICON_BY_NAME: Readonly<Record<string, GlassIconName>> = {
  LifeBuoy: 'life-buoy', Inbox: 'inbox', User: 'user', Users: 'users', FileText: 'file-text',
  KanbanSquare: 'square-kanban', CalendarDays: 'calendar-days', Mail: 'mail', Wallet: 'wallet',
  BarChart3: 'chart', Box: 'box', CircleDot: 'circle-dot', Trophy: 'trophy',
};

function typeIcon(t: ObjectTypeLite): GlassIconName {
  const named = (t as { icon?: string | null }).icon;
  if (named && Object.hasOwn(ICON_BY_NAME, named)) return ICON_BY_NAME[named]!;
  return glassIconForKey('type:' + t.key, glassIconForKey(t.base, 'box'));
}

const FILTER_GLASS_BY_ID: Readonly<Record<string, GlassIconName>> = {
  all: 'inbox',
  mine: 'users',
  'mine-open': 'users',
  open: 'circle-dot',
  done: 'tasks',
  unassigned: 'user-x',
  'in-progress': 'progress',
  today: 'sun',
  yesterday: 'history',
  'my-debts': 'alarm',
  overdue: 'flame',
  'sla-overdue': 'flame',
  week: 'calendar',
  won: 'trophy',
  lost: 'x-circle',
  queue: 'hand',
  'line-1': 'life-buoy',
  'line-2': 'users',
  waiting: 'comment',
  'delete-requested': 'trash',
};
const FILTER_GLASS_ICONS: Readonly<Record<string, GlassIconName>> = {
  Inbox: 'inbox',
  User: 'users',
  UserX: 'user-x',
  Hand: 'hand',
  CircleDot: 'circle-dot',
  CheckCircle2: 'tasks',
  Loader: 'progress',
  MessageCircle: 'comment',
  CalendarClock: 'history',
  AlarmClock: 'alarm',
  CalendarRange: 'calendar',
  Trophy: 'trophy',
  XCircle: 'x-circle',
  Trash2: 'trash',
};
function filterGlassIcon(filter: { id?: string; icon?: string }): GlassIconName {
  if (filter.id && FILTER_GLASS_BY_ID[filter.id]) return FILTER_GLASS_BY_ID[filter.id]!;
  return (filter.icon ? FILTER_GLASS_ICONS[filter.icon] : undefined) ?? 'filter';
}

// Текущий тип объекта и его базовый тип.
const activeType = computed(() => types.value.find((t) => t.key === active.value) ?? null);
const activeBase = computed(() => activeType.value?.base ?? active.value);

// CRM/денежные типы (сделки) получают вкладку «Отчёт» с воронкой.
const isDealType = computed(() => activeBase.value === 'deal' || active.value === 'deal');

const viewOptions = computed(() => {
  const base: { key: 'list' | 'board' | 'tasks' | 'calendar' | 'gantt' | 'report'; label: string }[] = [
    { key: 'list', label: t('Список') },
    { key: 'board', label: t('Доска') },
    { key: 'calendar', label: t('Календарь') },
    { key: 'gantt', label: t('Гант') },
  ];
  if (active.value === 'task') base.unshift({ key: 'tasks', label: t('Задачи') });
  // У обращения нет срока и начала — календарь и диаграмма Ганта были пусты
  // (AVA-61414). Очередь — это список и доска.
  if (active.value === 'ticket') return base.filter((o) => o.key !== 'calendar' && o.key !== 'gantt');
  if (isDealType.value) base.push({ key: 'report', label: t('Отчёт') });
  return base;
});

const viewSegmentedOptions = computed<SegmentedOption<ViewKey>[]>(() =>
  viewOptions.value.map((o) => ({ value: o.key, label: o.label })),
);

const currentTitle = computed(() => {
  if (special.value === 'overview') return t('Обзор');
  if (special.value === 'chronicle') return t('Хроника');
  if (special.value === 'assistant') return t('ИИ-ассистент');
  if (special.value === 'reports') return t('Отчёты');
  if (special.value === 'finance') return t('Финансы');
  if (special.value === 'documents') return t('Документооборот');
  if (special.value === 'mail') return t('Почта');
  if (special.value === 'dev') return t('Разработка');
  if (special.value === 'knowledge') return t('База знаний');
  if (special.value === 'calendar') return t('Календарь');
  if (special.value === 'admin') return t('Администрирование');
  if (special.value === 'settings') return t('Настройки');
  if (special.value === 'channels') return t('Каналы');
  if (special.value === 'trash') return t('Корзина');
  if (special.value === 'help') return t('Справка');
  if (special.value === 'about') return t('О программе');
  if (special.value === 'ui-kit') return t('UI-Kit витрина');
  return activeType.value?.name ?? 'Team ERP';
});

function syncSectionTitle(): void {
  if (!currentUser.value) {
    setTabTitle(null);
    return;
  }
  if (globalDetailOpen.value) return;
  const label = currentTitle.value;
  setTabTitle(label === 'Team ERP' ? null : label);
}

watch(
  [currentUser, special, active, view, currentTitle, globalDetailOpen],
  () => syncSectionTitle(),
  { immediate: true, flush: 'post' },
);

// ── фильтры: системные + сохранённые → активные условия ──
const systemFilters = computed<SystemFilter[]>(() => systemFiltersFor(active.value, activeBase.value));
/**
 * Числа у рабочих пресетов обращений («Очередь 4»). Считает список раздела
 * (RecordsView → ticket-queue-counts.ts) и присылает сюда; null — не пришли.
 */
const queueCounts = ref<Record<string, number> | null>(null);
/** Пресеты, чьё ненулевое число — тревога: клиента никто не взял или срок ответа прошёл. */
const ALARM_PRESETS: ReadonlySet<string> = new Set(['queue', 'sla-overdue']);
function queueCountOf(id: string): number | null {
  return active.value === 'ticket' ? (queueCounts.value?.[id] ?? null) : null;
}
// Раздел обращений вернули на календарь или Гант (из сохранённого экрана) —
// этих видов у него больше нет, показываем список.
watch([active, () => view.value], ([key, v]) => {
  if (key === 'ticket' && (v === 'calendar' || v === 'gantt')) view.value = 'list';
});

// Проекты для фильтра слева: без них нельзя было посмотреть задачи одного
// проекта, хотя проект у записей заполнен.
const projects = ref<{ id: number; title: string }[]>([]);

async function loadProjects(): Promise<void> {
  try {
    // Справочник вместо полного списка: для выпадающего списка нужны только
    // номер и название, а записи приезжали со всеми полями и данными импорта.
    const rows = await api.recordsLookup('project');
    projects.value = rows
      .map((r) => ({ id: r.id, title: r.title || `#${r.id}` }))
      .sort((a, b) => a.title.localeCompare(b.title, intlLocale()));
  } catch {
    projects.value = [];   // без списка проектов остальные фильтры работают
  }
}

const activeConditions = computed<FilterConditions>(() => {
  if (activeFilterId.value.startsWith('saved:')) {
    const id = Number(activeFilterId.value.slice('saved:'.length));
    const sv = savedViews.value.find((v) => v.id === id);
    return (sv?.conditions ?? {}) as FilterConditions;
  }
  const sf = systemFilters.value.find((f) => f.id === activeFilterId.value);
  return sf?.conditions ?? {};
});

function isFilterActive(id: string): boolean {
  return activeFilterId.value === id;
}
function selectSystemFilter(id: string): void {
  mobileFiltersOpen.value = false;
  filterExplicitlySelected.value = true;
  if (active.value === 'task' && id === 'mine') resetTaskViewScope();
  activeFilterId.value = id;
}
function selectSavedFilter(sv: SavedView): void {
  mobileFiltersOpen.value = false;
  filterExplicitlySelected.value = true;
  activeFilterId.value = `saved:${sv.id}`;
  // Если у планировщика задано предпочитаемое представление — переключаемся на него.
  if (sv.view && isViewKey(sv.view) && viewOptions.value.some((o) => o.key === sv.view)) {
    view.value = sv.view as typeof view.value;
  }
}

function isViewKey(v: string): boolean {
  return v === 'list' || v === 'board' || v === 'tasks' || v === 'calendar' || v === 'gantt' || v === 'report';
}

/*
 * Сохранённые фильтры раздела — только его собственные.
 *
 * Ответ приходил асинхронно и мог обогнать смену раздела: в «Обращениях»
 * всплывал фильтр «product», заведённый для задач, а его условия к
 * обращениям неприменимы. Помечаем запрос разделом и выбрасываем ответы,
 * пришедшие после ухода в другой раздел; на всякий случай отсеиваем чужие
 * записи и по типу в самом ответе.
 */
let viewsRequestFor = '';
/** Фильтры не загрузились — так и пишем, а не «Нет сохранённых». */
const viewsError = ref('');

async function loadViews(typeKey: string): Promise<void> {
  viewsRequestFor = typeKey;
  viewsError.value = '';
  try {
    const list = await api.views(typeKey);
    if (viewsRequestFor !== typeKey) return;
    savedViews.value = list.filter((v) => !v.objectTypeKey || v.objectTypeKey === typeKey);
  } catch (e) {
    if (viewsRequestFor !== typeKey) return;
    savedViews.value = [];
    viewsError.value = humanizeError(e).message;
  }
}

// Настройки создаваемого фильтра. Раньше диалог спрашивал только название и
// сохранял текущий системный фильтр как есть — собрать свой набор условий было
// нельзя, и непонятно, что вообще сохраняется.
const draft = ref<FilterConditions>({ statusState: 'open' });

function openSaveDialog(): void {
  editingViewId.value = null;
  projectQuery.value = '';
  saveName.value = '';
  // Отталкиваемся от того, что выбрано сейчас: так видно, что именно сохраняем.
  draft.value = { ...activeConditions.value };
  if (!draft.value.statusState) draft.value.statusState = 'open';
  saveDialogOpen.value = true;
}

// Поиск проекта по буквам: перечень слишком длинный для выпадающего списка.
const projectQuery = ref('');

/*
 * Проект ищем на сервере, а не в загруженном справочнике.
 *
 * Справочник отдаёт 50 последних проектов из трёхсот с лишним, и поиск по
 * буквам шёл только по ним: остальные проекты в фильтр было не выбрать —
 * «поиск по проектам не находит часть проектов» (жучок №133).
 */
const projectSearchHits = ref<{ id: number; title: string }[]>([]);
const projectSearchError = ref('');
/** Названия всех проектов, что встречались: и из справочника, и из поиска. */
const projectTitles = ref<Map<number, string>>(new Map());
let projectSearchSeq = 0;
let projectSearchTimer: ReturnType<typeof setTimeout> | null = null;

function rememberProjects(list: readonly { id: number; title: string }[]): void {
  const next = new Map(projectTitles.value);
  for (const p of list) next.set(p.id, p.title);
  projectTitles.value = next;
}

async function searchProjects(q: string): Promise<void> {
  const seq = ++projectSearchSeq;
  projectSearchError.value = '';
  try {
    const rows = await api.recordsLookup('project', q);
    if (seq !== projectSearchSeq) return;
    projectSearchHits.value = rows.map((r) => ({ id: r.id, title: r.title || `#${r.id}` }));
    rememberProjects(projectSearchHits.value);
  } catch (e) {
    if (seq !== projectSearchSeq) return;
    projectSearchHits.value = [];
    projectSearchError.value = e instanceof Error ? e.message : t('Не удалось найти проекты');
  }
}

watch(projectQuery, (value) => {
  if (projectSearchTimer) clearTimeout(projectSearchTimer);
  const q = value.trim();
  if (!q) { projectSearchSeq++; projectSearchHits.value = []; projectSearchError.value = ''; return; }
  projectSearchTimer = setTimeout(() => void searchProjects(q), 250);
});

const projectMatches = computed(() => {
  const q = projectQuery.value.trim().toLowerCase();
  if (!q) return [];
  const local = projects.value.filter((p) => p.title.toLowerCase().includes(q));
  const seen = new Set(local.map((p) => p.id));
  return [...local, ...projectSearchHits.value.filter((p) => !seen.has(p.id))].slice(0, 30);
});

const pickedProjects = computed(() =>
  (draft.value.projectIds ?? []).map((id) => ({ id, title: projectTitle(id) })));

function projectTitle(id: number): string {
  return projectTitles.value.get(id) ?? projects.value.find((p) => p.id === id)?.title ?? `#${id}`;
}

function toggleProject(id: number): void {
  const cur = new Set(draft.value.projectIds ?? []);
  if (cur.has(id)) cur.delete(id);
  else cur.add(id);
  draft.value = { ...draft.value, projectIds: [...cur], projectId: undefined };
}

/** Человеческое описание условий — чтобы было видно, что сохраняется. */
const draftSummary = computed<string>(() => {
  const d = draft.value;
  const parts: string[] = [];
  if (d.statusState === 'open') parts.push(t('открытые'));
  else if (d.statusState === 'done') parts.push(t('завершённые'));
  if (d.mine) parts.push(t('мои'));
  if (d.unassigned) parts.push(t('без исполнителя'));
  const ids = d.projectIds?.length ? d.projectIds : (d.projectId != null ? [d.projectId] : []);
  if (ids.length === 1) parts.push(t('проект «{v0}»', { v0: projectTitle(ids[0]!) }));
  else if (ids.length > 1) parts.push(t('проектов: {v0}', { v0: ids.length }));
  if (d.due === 'overdue') parts.push(t('просроченные'));
  else if (d.due === 'today') parts.push(t('срок сегодня'));
  else if (d.due === 'week') parts.push(t('срок на неделе'));
  else if (d.due === 'none') parts.push(t('без срока'));
  if (d.search) parts.push(t('поиск «{v0}»', { v0: d.search }));
  return parts.length ? parts.join(' · ') : t('все записи раздела');
});
// id редактируемого фильтра: null — создаём новый.
const editingViewId = ref<number | null>(null);

/** Открыть сохранённый фильтр, чтобы посмотреть и поправить его настройки. */
function openEditFilter(sv: SavedView): void {
  projectQuery.value = '';
  editingViewId.value = sv.id;
  saveName.value = sv.name;
  draft.value = { ...(sv.conditions as FilterConditions) };
  saveDialogOpen.value = true;
}

/** Отказ сохранения — в самом окне фильтра, рядом с названием. */
const saveError = ref('');
watch(saveName, () => { saveError.value = ''; });
watch(saveDialogOpen, (open) => { if (!open) saveError.value = ''; });

/*
 * Название фильтра в разделе — уникальное (жучок №152).
 *
 * Два фильтра «QA-TEST» в списке не отличить. Сначала проверяем по уже
 * загруженному списку, чтобы ответить сразу; окончательно решает сервер (409)
 * — список мог устареть в соседней вкладке.
 */
function duplicateViewName(name: string, exceptId: number | null): boolean {
  const key = name.trim().toLowerCase();
  return savedViews.value.some((v) => v.id !== exceptId && v.name.trim().toLowerCase() === key);
}

async function submitSaveFilter(): Promise<void> {
  const name = saveName.value.trim();
  if (!name) return;
  const oldId = editingViewId.value;
  if (duplicateViewName(name, oldId)) {
    saveError.value = t('Фильтр «{v0}» уже есть — выберите другое название', { v0: name });
    return;
  }
  try {
    // Правка — замена одной операцией на сервере (replaces): раньше шли два
    // запроса «создать, затем удалить», и при сбое второго оставалось два фильтра.
    const created = await api.createView({
      name,
      objectTypeKey: active.value,
      conditions: { ...draft.value },
      view: view.value,
      ...(oldId != null ? { replaces: oldId } : {}),
    });
    savedViews.value = [...savedViews.value.filter((v) => v.id !== oldId), created];
    activeFilterId.value = `saved:${created.id}`;
    editingViewId.value = null;
    saveDialogOpen.value = false;
  } catch (e) {
    saveError.value = (e as Error).message;
  }
}
async function removeSavedFilter(sv: SavedView): Promise<void> {
  const ok = await confirmAction(t('Удалить фильтр «{v0}»?', { v0: sv.name }), {
    effect: t('Сохранённый фильтр исчезнет из боковой панели.'),
    scope: t('Только выбранный фильтр. Записи раздела не затрагиваются.'),
    undo: t('Создайте фильтр заново через «Сохранить текущий фильтр».'),
  }, { confirmLabel: t('Удалить'), destructive: true });
  if (!ok) return;
  try {
    await api.deleteView(sv.id);
    savedViews.value = savedViews.value.filter((v) => v.id !== sv.id);
    if (activeFilterId.value === `saved:${sv.id}`) {
      filterExplicitlySelected.value = false;
      activeFilterId.value = defaultFilterForType(active.value);
    }
    toast.success(t('Фильтр «{v0}» удалён', { v0: sv.name }));
  } catch (e) {
    error.value = humanizeError(e).message;
  }
}

async function openNavKey(key: string): Promise<boolean> {
  if (key.startsWith('type:')) {
    const typeKey = key.slice('type:'.length);
    if (!types.value.some((t) => t.key === typeKey)) return false;
    await selectType(typeKey);
    return !special.value && active.value === typeKey;
  }
  if ((VIEW_SPECIALS as readonly string[]).includes(key)) {
    const target = key as ViewSpecial;
    if (!canAccessSpecial(target)) return false;
    await selectSpecial(target);
    return special.value === target;
  }
  return false;
}

/** Открыть первый реально доступный раздел (никогда не застревая на закрытом `type:task`). */
async function openFallbackScreen(): Promise<void> {
  suppressNextHistoryPush();
  const candidate = pickFallbackNavKey({
    accessibleTabs: accessibleTabs.value,
    navGroups: navGroups.value,
    permissionRoleKey: currentUser.value?.permissionRoleKey,
  });
  if (await openNavKey(candidate)) return;
  suppressNextHistoryPush();
  await selectSpecial('about');
}

/** Плавный откат при переходе на несуществующий раздел (#view=type:unknown и др.). */
async function fallbackFromUnknownSection(): Promise<void> {
  suppressNextHistoryPush();
  error.value = '';
  viewsError.value = '';
  toast.info(t('Раздел не найден — открыт стартовый экран'));
  const pinned = homeScreen.value ? resolveHomeScreen(homeScreen.value, VIEW_SPECIALS) : null;
  if (pinned?.kind === 'special' && canAccessSpecial(pinned.key as ViewSpecial)) {
    await selectSpecial(pinned.key as ViewSpecial);
    if (special.value === pinned.key) return;
  } else if (pinned?.kind === 'type' && types.value.some((t) => t.key === pinned.key)) {
    await selectType(pinned.key);
    return;
  }
  await openFallbackScreen();
}

// ── выбор модуля ──
async function selectType(key: string): Promise<boolean> {
  if ((typesLoaded.value || types.value.length > 0) && !types.value.some((t) => t.key === key)) {
    await fallbackFromUnknownSection();
    return false;
  }
  if (!sectionChangeForRecord && (special.value !== '' || active.value !== key)) {
    const allowed = checkBeforeNavigate();
    if (allowed === false) return false;
    if (allowed !== true && !(await allowed)) return false;
  }
  active.value = key;
  special.value = '';
  view.value = key === 'task' ? 'tasks' : 'list';
  filterExplicitlySelected.value = false;
  activeFilterId.value = defaultFilterForType(key); // пресет раздела по умолчанию с учётом роли
  queueCounts.value = null;
  if (error.value) {
    if (!typesLoaded.value) void retryBootstrap();
    else error.value = '';
  }
  await loadViews(key);
  return true;
}
// Только заголовок черновика в памяти. Заполнять и подтверждать задачу
// пользователь будет в обычной форме списка задач.
const taskDraftTitle = ref('');
const canOpenTasks = computed(() => types.value.some(t => t.key === 'task'));
async function prepareTask(title: string): Promise<void> {
  if (!canOpenTasks.value) return;
  taskDraftTitle.value = title;
  if (!(await selectType('task'))) return;
  view.value = 'list';
}
watch([active, special, view], () => {
  if (active.value !== 'task' || special.value || view.value !== 'list') taskDraftTitle.value = '';
});
// Drill-down из «Обзора»: переход в раздел типа + опциональный системный фильтр (open/today/overdue).
/*
 * Переход из плитки «Обзора» — в список с тем самым фильтром.
 *
 * Клик по «Открытым задачам» открывал задачник в папке «Сегодня»: раздел
 * задач по умолчанию показывает папки, а фильтр не успевал примениться —
 * список системных фильтров считается уже после смены раздела. Ждём
 * пересчёта и показываем список, где цифра плитки и есть содержимое.
 */
async function onDashboardNavigate(p: { type: string; filter?: string }): Promise<void> {
  if (!(await selectType(p.type))) return;
  await nextTick();
  if (p.filter && systemFilters.value.some((f) => f.id === p.filter)) {
    filterExplicitlySelected.value = true;
    activeFilterId.value = p.filter;
    if (p.type === 'task') view.value = 'list';
  }
}
async function selectSpecial(v: ViewSpecial): Promise<boolean> {
  if (v === 'knowledge') {
    if (!isStaffSession.value) return false;
    if (!sectionChangeForRecord && special.value !== v) {
      const allowed = checkBeforeNavigate();
      if (allowed === false) return false;
      if (allowed !== true && !(await allowed)) return false;
    }
    const isKnowledgeHash = readHash('view') === 'knowledge';
    const raw = isKnowledgeHash ? readHash('article') : null;
    const id = raw && /^\d+$/.test(raw) ? Number(raw) : null;
    knowledgeArticleId.value = id != null && Number.isSafeInteger(id) && id > 0 ? id : null;
    const rawSpace = isKnowledgeHash ? readHash('space') : null;
    knowledgeSpace.value = rawSpace === 'wiki' || rawSpace === 'helpdesk' ? rawSpace : null;
    if (!sectionChangeForRecord) dropGlobalCard();
    special.value = v;
    if (error.value) {
      if (!typesLoaded.value) void retryBootstrap();
      else error.value = '';
    }
    return true;
  }
  /*
   * «Админ» — только владельцу и администратору.
   *
   * Пункта в меню у сотрудника нет, но по адресу #view=admin экран открывался:
   * заголовок «Администрирование платформы», вкладки, пустые списки и ошибки
   * доступа вместо данных. Сервер данные не отдаёт, а вид обещал обратное.
   */
  if ((v === 'admin' || v === 'ui-kit') && !canConfigure.value) return false;
  // «Корзина» — не раздел из настроек видимости, а личный инструмент рядом со
  // сменой пароля: списком разделов её не закрывают, иначе пункт в меню есть,
  // а экран по нему не открывается.
  // «О программе» — тоже не раздел: версии и их состав нужны каждому.
  if (v !== 'trash' && v !== 'about' && v !== 'help' && v !== 'ui-kit' && !sectionOpen(v)) return false;
  if (!sectionChangeForRecord && special.value !== v) {
    const allowed = checkBeforeNavigate();
    if (allowed === false) return false;
    if (allowed !== true && !(await allowed)) return false;
  }
  if (!sectionChangeForRecord) dropGlobalCard();
  special.value = v;
  if (error.value) {
    if (!typesLoaded.value) void retryBootstrap();
    else error.value = '';
  }
  return true;
}

// ── восстановление открытого раздела после обновления страницы ──
// Текущий раздел кладём в hash (#view=mail / #view=type:task) и читаем при загрузке —
// иначе F5 всегда сбрасывал на «Задачи». Не конфликтует с deep-link /record/<id> (path).
// «Ассистента» в списке не было: ссылка #view=assistant после F5 открывала
// «Задачи» (жучок №211, п. 1).
const VIEW_SPECIALS = ['settings', 'channels', 'overview', 'chronicle', 'reports', 'mail', 'calendar', 'admin', 'dev', 'finance', 'trash', 'documents', 'assistant', 'knowledge', 'help', 'about', 'ui-kit'] as const;
type ViewSpecial = (typeof VIEW_SPECIALS)[number];

const HOME_KEY = 'avateam.home';

// Ширина карточки-панели в «Разработке»: тянется за левый край и помнится.
const CARD_WIDTH_KEY = 'avateam.dev.card-width';
const CARD_WIDTH_MIN = 480;
const CARD_WIDTH_DEFAULT = 800;
const cardWidth = ref<number>(
  (() => { const n = Number(localStorage.getItem(CARD_WIDTH_KEY)); return Number.isFinite(n) && n >= CARD_WIDTH_MIN ? n : CARD_WIDTH_DEFAULT; })()
);
function currentCardWidthMax(): number {
  return typeof window !== 'undefined' ? Math.max(CARD_WIDTH_MIN, Math.round(window.innerWidth * 0.95)) : 1200;
}
function onCardResizeKey(e: KeyboardEvent): void {
  const step = e.shiftKey ? 48 : 16;
  const max = currentCardWidthMax();
  if (e.key === 'ArrowLeft') {
    cardWidth.value = Math.min(max, cardWidth.value + step);
  } else if (e.key === 'ArrowRight') {
    cardWidth.value = Math.max(CARD_WIDTH_MIN, cardWidth.value - step);
  } else if (e.key === 'Home') {
    cardWidth.value = CARD_WIDTH_DEFAULT;
  } else if (e.key === 'End') {
    cardWidth.value = max;
  } else {
    return;
  }
  e.preventDefault();
  try {
    localStorage.setItem(CARD_WIDTH_KEY, String(cardWidth.value));
  } catch { /* ignore */ }
}
function resetCardWidth(): void {
  cardWidth.value = CARD_WIDTH_DEFAULT;
  try {
    localStorage.setItem(CARD_WIDTH_KEY, String(cardWidth.value));
  } catch { /* ignore */ }
}

/** Ключ текущего раздела для закрепа/порядка. */
function currentScreenKey(): string {
  return special.value ? special.value : `type:${active.value}`;
}

const homeScreen = ref<string | null>(localStorage.getItem(HOME_KEY));
const isHomePinned = computed(() => homeScreen.value === currentScreenKey());

// ── шапка: вкладки разделов, разложенные по группам (nav-groups.ts) ──
interface NavTab {
  key: string;
  label: string;
  icon: GlassIconName;
  /** Основа типа записи — по ней встаёт в группу тип, которого нет в NAV_GROUPS. */
  base?: string;
  isActive: () => boolean;
  open: () => void | Promise<boolean | void>;
  hidden?: () => boolean;
  /** Число на кнопке раздела: непрочитанные письма. 0 — не рисуем. */
  badge?: () => number;
}

/**
 * Все вкладки, к которым у пользователя есть доступ (включая скрытые им
 * самим) — их видит настройка панели. «Ассистент» и «Админ» в строку не
 * входят: первый открывается кнопкой ✦ справа, второй — из меню аватара.
 */
const accessibleTabs = computed<NavTab[]>(() => {
  const base: NavTab[] = [
    { key: 'overview', label: t('Обзор'), icon: glassIconForKey('overview'), isActive: () => special.value === 'overview', open: () => selectSpecial('overview'), hidden: () => !sectionOpen('overview') },
    ...types.value.map((t): NavTab => ({
      key: `type:${t.key}`, label: t.name, icon: typeIcon(t), base: t.base,
      isActive: () => !special.value && active.value === t.key,
      open: () => selectType(t.key),
    })),
    { key: 'knowledge', label: t('База знаний'), icon: glassIconForKey('knowledge'), isActive: () => special.value === 'knowledge', open: openKnowledge, hidden: () => !canOpenKnowledge.value },
    { key: 'channels', label: t('Каналы'), icon: glassIconForKey('channels'), isActive: () => special.value === 'channels', open: () => selectSpecial('channels'), hidden: () => !sectionOpen('channels') },
    { key: 'dev', label: t('Разработка'), icon: glassIconForKey('dev'), isActive: () => special.value === 'dev', open: () => selectSpecial('dev'), hidden: () => !sectionOpen('dev') },
    { key: 'mail', label: t('Почта'), icon: glassIconForKey('mail'), isActive: () => special.value === 'mail', open: () => selectSpecial('mail'), hidden: () => !sectionOpen('mail'), badge: () => mailUnread.value },
    { key: 'documents', label: t('Документооборот'), icon: glassIconForKey('documents'), isActive: () => special.value === 'documents', open: () => selectSpecial('documents'), hidden: () => !sectionOpen('documents') },
    { key: 'calendar', label: t('Календарь'), icon: glassIconForKey('calendar'), isActive: () => special.value === 'calendar', open: () => selectSpecial('calendar'), hidden: () => !sectionOpen('calendar') },
    { key: 'chronicle', label: t('Хроника'), icon: glassIconForKey('chronicle'), isActive: () => special.value === 'chronicle', open: () => selectSpecial('chronicle'), hidden: () => !sectionOpen('chronicle') },
    { key: 'reports', label: t('Отчёты'), icon: glassIconForKey('reports'), isActive: () => special.value === 'reports', open: () => selectSpecial('reports'), hidden: () => !sectionOpen('reports') },
    { key: 'finance', label: t('Финансы'), icon: glassIconForKey('finance'), isActive: () => special.value === 'finance', open: () => selectSpecial('finance'), hidden: () => !canFinance.value },
  ];
  return base.filter((t) => !t.hidden?.());
});

const accessiblePaletteSpecials = computed<PaletteSpecial[]>(() => {
  const out: PaletteSpecial[] = [];
  if (sectionOpen('overview')) out.push('overview');
  if (sectionOpen('chronicle')) out.push('chronicle');
  if (sectionOpen('calendar')) out.push('calendar');
  if (sectionOpen('documents')) out.push('documents');
  if (sectionOpen('mail')) out.push('mail');
  if (sectionOpen('channels')) out.push('channels');
  if (canOpenKnowledge.value) out.push('knowledge');
  if (sectionOpen('dev')) out.push('dev');
  if (sectionOpen('reports')) out.push('reports');
  if (canFinance.value) out.push('finance');
  if (sectionOpen('assistant')) out.push('assistant');
  if (canConfigure.value && sectionOpen('admin')) out.push('admin');
  if (sectionOpen('settings')) out.push('settings');
  out.push('trash', 'help', 'about');
  return out;
});

/** Группы шапки: без скрытых пользователем вкладок, в личном порядке. */
const navGroups = computed(() => buildNavGroups(accessibleTabs.value, navOrder.value, navHidden.value));

// Публикуем каталог (key+label+base) в стор настроек панели.
watch(accessibleTabs, (tabs) => {
  navCatalog.value = tabs.map((t) => ({ key: t.key, label: t.label, base: t.base }));
}, { immediate: true });

/**
 * Группа подсвечена, если открыт любой её раздел — и скрытый пользователем
 * тоже: в скрытый раздел приходят по ссылке и из поиска, и без подсветки шапка
 * не говорила бы, где человек находится.
 */
function groupIsActive(g: NavGroup<NavTab>): boolean {
  return accessibleTabs.value.some((t) => t.isActive() && groupOf(t.key, t.base) === g.key);
}

const activeOverflowTab = computed(() => accessibleTabs.value.find((t) =>
  t.isActive() && hiddenGroups.value.some((g) => groupOf(t.key, t.base) === g.key),
));

/** Число на группе — сумма чисел её разделов (непрочитанные письма у «Связи»). */
function groupBadge(g: NavGroup<NavTab>): number {
  return g.items.reduce((sum, t) => sum + (t.badge?.() ?? 0), 0);
}

/**
 * Группа из одного раздела — обычная вкладка с его названием: «Разработка»
 * у разработчика, «Задача» у сотрудника, которому открыт только задачник.
 */
function groupLabel(g: NavGroup<NavTab>): string {
  return g.items.length === 1 ? g.items[0]!.label : g.label;
}

// Где человек был в группе последним: туда ведёт нажатие на группу. Следим за
// самим экраном, а не за кликами — в раздел приходят и из поиска, и по ссылке.
watch([() => currentScreenKey(), accessibleTabs], ([key, tabs]) => {
  const tab = tabs.find((t) => t.key === key);
  const group = tab ? groupOf(tab.key, tab.base) : null;
  if (tab && group) rememberNavLast(group, tab.key);
}, { immediate: true });

/**
 * Элементы групп в шапке: список раздела открывается под всей группой, от её
 * левого края. Привязанный к стрелке, он вставал под соседнюю группу.
 */
const groupEls = ref<Partial<Record<NavGroupKey, HTMLElement>>>({});
function setGroupEl(key: NavGroupKey, el: Element | ComponentPublicInstance | null): void {
  const node = el instanceof HTMLElement ? el : undefined;
  if (groupEls.value[key] !== node) groupEls.value = { ...groupEls.value, [key]: node };
}

/** Перетаскивание групп в шапке — личный порядок, как у проектов в «Разработке». */
const dragGroup = ref<NavGroupKey | null>(null);

// Полная карточка внутри dev-панели (переключается кнопкой в Weeek-виде).
const devFullCard = ref(false);
const devPanelAsideRef = ref<HTMLElement | null>(null);
let previouslyFocused: HTMLElement | null = null;

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'audio[controls]',
  'video[controls]',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
    if (el.tabIndex < 0 || el.closest('[hidden], [inert]')) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
}

function onDevPanelTab(e: KeyboardEvent): void {
  const aside = devPanelAsideRef.value;
  if (!aside) return;
  const activeEl = document.activeElement as HTMLElement | null;
  // Не перехватываем Tab внутри портальных диалогов/меню поверх панели.
  if (
    activeEl &&
    !aside.contains(activeEl) &&
    activeEl.closest('[role="dialog"], [role="alertdialog"], [data-reka-popper-content-wrapper]')
  ) {
    return;
  }
  const focusables = getFocusableElements(aside);
  if (focusables.length === 0) {
    e.preventDefault();
    aside.focus();
    return;
  }
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  if (e.shiftKey) {
    if (!activeEl || activeEl === aside || activeEl === first || !aside.contains(activeEl)) {
      e.preventDefault();
      last.focus();
    }
  } else if (!activeEl || activeEl === last || !aside.contains(activeEl)) {
    e.preventDefault();
    first.focus();
  }
}

const showGlobalDetailPanel = computed(
  () => globalDetailOpen.value && globalDetailId.value != null && !showDevRecordPanel.value,
);
/**
 * Отчёты и Документооборот хранят локальное состояние (конструктор, кейс/фильтры):
 * прячем их через v-show при открытии записи поверх, чтобы возврат не стирал работу.
 */
const preserveUnderGlobalCard = computed(
  () => special.value === 'reports' || special.value === 'documents',
);
watch(
  () => globalDetailOpen.value && globalDetailId.value != null && showDevRecordPanel.value,
  (open) => {
    if (!open) return;
    const current = document.activeElement;
    if (current instanceof HTMLElement && (!devPanelAsideRef.value || !devPanelAsideRef.value.contains(current))) {
      previouslyFocused = current;
    }
    void nextTick(() => {
      const aside = devPanelAsideRef.value;
      if (aside && !aside.contains(document.activeElement)) aside.focus();
    });
  },
);
/**
 * Когда запись последний раз меняли в панели.
 *
 * Доска держит свой список карточек: сменил приоритет в панели — цвет полосы
 * на доске оставался прежним до нажатия «Обновить», хотя оба вида на экране
 * рядом. Отметка времени будит доску перечитать карточки.
 */
const devRecordChangedAt = ref(0);
/** Вкладка «Администрирования», с которой открыть раздел (из уведомления). */
const adminTab = ref<'users' | 'requests' | 'bugs' | 'mailboxes' | undefined>(undefined);

/** Открыть админ-раздел на нужной вкладке — из уведомления без записи. */
function openAdminScreen(screen: 'bugs' | 'requests' | 'users'): void {
  adminTab.value = screen;
  selectSpecial('admin');
}

/** Маршрутизация кликов по уведомлениям без записи (A1-04). */
function onNotificationScreen(screen: NotificationScreen): void {
  if (screen === 'bugs' || screen === 'bug-mine') {
    if (canConfigure.value && sectionOpen('admin')) {
      openAdminScreen('bugs');
      return;
    }
    // Неадмин кликнул по bug_fixed/bug_comment: открываем диалог багрепортов сразу на «Мои репорты».
    bugScreenshot.value = null;
    bugDiagnostics.value = collectDiagnostics(special.value || active.value);
    bugDialogInitialTab.value = 'mine';
    bugDialogOpen.value = true;
    return;
  }
  if (screen === 'requests') {
    if (canConfigure.value && sectionOpen('admin')) openAdminScreen('requests');
    return;
  }
  if (screen === 'mail') {
    if (sectionOpen('mail')) selectSpecial('mail');
    return;
  }
  if (screen === 'my-mcp') {
    if (sectionOpen('settings')) {
      writeHash('s', 'my-mcp');
      selectSpecial('settings');
    }
  }
}
watch(globalDetailOpen, (v) => { if (!v) devFullCard.value = false; });
// Другая задача — снова обычная карточка. Признак жил до закрытия панели, и
// человек, однажды нажавший «Полная карточка», дальше открывал в полном виде
// все задачи подряд — не понимая, почему панель ведёт себя не так, как раньше.
watch(globalDetailId, () => { devFullCard.value = false; });

/**
 * «Разработка»: панель задачи не имеет оверлея, и закрыть её кликом по
 * свободной области было нельзя (баг №5). Клик по main закрывает панель;
 * клик по другой карточке доски всё равно откроет её (pointerdown закрывает,
 * последующий click открывает заново). Портальные меню/диалоги живут вне
 * main — их клики панель не трогают.
 */
function onMainPointerDown(): void {
  if (showDevRecordPanel.value && globalDetailOpen.value) closeGlobalCard();
}

function startCardResize(e: PointerEvent): void {
  e.preventDefault();
  // Захват курсора и запрет выделения: без них курсор «срывается» с ручки,
  // а страница начинает выделять текст.
  (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  const prevSelect = document.body.style.userSelect;
  const prevCursor = document.body.style.cursor;
  document.body.style.userSelect = 'none';
  document.body.style.cursor = 'col-resize';
  // Ширина меняется на дельту движения от точки захвата, а не привязывается
  // к абсолютной позиции курсора: иначе панель прыгала при первом же пикселе,
  // если схватились не ровно за границу.
  const startX = e.clientX;
  const startWidth = Math.min(cardWidth.value, Math.round(window.innerWidth * 0.95));
  const move = (ev: PointerEvent): void => {
    const max = Math.round(window.innerWidth * 0.95);
    cardWidth.value = Math.min(max, Math.max(CARD_WIDTH_MIN, startWidth + (startX - ev.clientX)));
  };
  const up = (): void => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    document.body.style.userSelect = prevSelect;
    document.body.style.cursor = prevCursor;
    localStorage.setItem(CARD_WIDTH_KEY, String(cardWidth.value));
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

/**
 * Жучок: автоскриншот экрана (ДО открытия окна — иначе окно попадёт в кадр),
 * затем диалог с превью и описанием. Отправка и диагностика — в BugReportDialog.
 */
const bugDialogOpen = ref(false);
const bugDialogInitialTab = ref<'new' | 'mine' | 'external'>('new');
const bugScreenshot = ref<string | null>(null);
const bugDiagnostics = ref<BugDiagnostics>(collectDiagnostics(''));
const bugCapturing = ref(false);

async function openBugReport(opts: { extra?: Record<string, unknown>; beforeOpen?: () => Promise<void> } = {}): Promise<void> {
  if (bugCapturing.value) return;
  bugCapturing.value = true;
  try {
    bugDialogInitialTab.value = 'new';
    bugDiagnostics.value = { ...collectDiagnostics(special.value || active.value), ...opts.extra };
    const shot = await captureScreenshot();
    bugScreenshot.value = shot.dataUrl;
    if (shot.error) bugDiagnostics.value = { ...bugDiagnostics.value, screenshotError: shot.error };
    await opts.beforeOpen?.();
    bugDialogOpen.value = true;
  } finally {
    bugCapturing.value = false;
  }
}

/**
 * Жучок из «Поиска везде» (⌘K).
 *
 * Палитра модальная: кнопка жучка в шапке под ней недоступна, и сообщить о
 * результатах поиска было нельзя (жучок №151). Снимок снимаем при открытой
 * палитре — в кадре её результаты, — затем закрываем её и открываем окно
 * репорта. Запрос кладём в диагностику: по снимку его не всегда видно.
 */
function reportBugFromPalette(query: string): void {
  void openBugReport({
    extra: { paletteQuery: query },
    beforeOpen: async () => { cmdOpen.value = false; await nextTick(); },
  });
}

/**
 * Встреча из «Поиска везде» — календарь на её дне, видом «день» (жучок №151).
 * Календарь читает день и вид из адреса при монтировании; если он уже открыт,
 * пересоздаём его ключом, чтобы перечитал.
 */
const calendarKey = ref(0);
const channelWindow = ref<DateRange>();
function openOverviewChannels(range: DateRange): void {
  if (!sectionOpen('channels')) return;
  channelWindow.value = range;
  selectSpecial('channels');
}
function openOverviewCalendar(mode: 'day' | 'week', date: string): void {
  if (!sectionOpen('calendar')) return;
  writeHash('caldate', date);
  writeHash('cal', mode);
  selectSpecial('calendar');
}
function openCalendarEvent(hit: { startAt: string }): void {
  const d = new Date(hit.startAt);
  if (Number.isNaN(d.getTime())) return;
  const pad = (n: number) => String(n).padStart(2, '0');
  writeHash('caldate', `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  writeHash('cal', 'day');
  dropGlobalCard();
  if (special.value === 'calendar') calendarKey.value += 1;
  else selectSpecial('calendar');
}

/** Закрепить текущий раздел стартовым; повторное нажатие снимает закреп. */
function setHomeScreen(): void {
  const value = currentScreenKey();
  if (homeScreen.value === value) {
    homeScreen.value = null;
    localStorage.removeItem(HOME_KEY);
    toast.success(t('Закреп снят — вход снова открывает «Задачи»'));
    return;
  }
  homeScreen.value = value;
  localStorage.setItem(HOME_KEY, value);
  toast.success(t('Этот раздел будет открываться при входе'));
}

/** Логотип ведёт «домой»: в закреплённый стартовый раздел, без закрепа — в «Задачи» или первый доступный раздел. */
async function goHome(): Promise<void> {
  const home = resolveHomeScreen(homeScreen.value, VIEW_SPECIALS);
  const canOpenPinnedSpecial =
    home.kind === 'special' && canAccessSpecial(home.key as ViewSpecial);
  if (canOpenPinnedSpecial) {
    const before = currentScreenKey();
    const ok = await selectSpecial(home.key as ViewSpecial);
    if (!ok || (before !== home.key && currentScreenKey() === before)) return;
    dropGlobalCard();
    return;
  }
  const targetKey = home.kind === 'type' ? home.key : 'task';
  if (!typesLoaded.value || types.value.some((t) => t.key === targetKey)) {
    const before = currentScreenKey();
    const ok = await selectType(targetKey);
    if (!ok || (before !== `type:${targetKey}` && currentScreenKey() === before)) return;
    dropGlobalCard();
    return;
  }
  dropGlobalCard();
  await openFallbackScreen();
}

const financeCheckDone = ref(currentUser.value?.canFinance !== undefined);

function canAccessSpecial(v: ViewSpecial): boolean {
  if (v === 'knowledge') return isStaffSession.value;
  if (v === 'admin') return canConfigure.value && sectionOpen('admin');
  if (v === 'ui-kit') return canConfigure.value;
  if (v === 'trash' || v === 'about' || v === 'help') return true;
  return sectionOpen(v);
}

function denySectionAccess(target: ViewSpecial): void {
  suppressNextHistoryPush();
  toast.warning(t('У вас нет доступа к этому разделу'), { id: 'section-access-denied' });
  dropSectionHash(target);
  writeHash('tab', null);
  const fallbackKey = pickFallbackNavKey({
    accessibleTabs: accessibleTabs.value,
    navGroups: navGroups.value,
    permissionRoleKey: currentUser.value?.permissionRoleKey,
  });
  if (fallbackKey.startsWith('type:')) {
    const typeKey = fallbackKey.slice('type:'.length);
    if (special.value !== '' || active.value !== typeKey) {
      special.value = '';
      active.value = typeKey;
    }
    writeHash('view', `type:${typeKey}`);
    return;
  }
  if ((VIEW_SPECIALS as readonly string[]).includes(fallbackKey)) {
    const v = fallbackKey as ViewSpecial;
    if (special.value !== v) special.value = v;
    writeHash('view', v);
  }
}

function checkPendingDeniedFinanceHash(): void {
  if (!currentUser.value || !financeCheckDone.value || canFinance.value) return;
  if (readHash('view') === 'finance') {
    denySectionAccess('finance');
  }
}

// До ответа /auth/me сохранённая копия профиля не открывает «Финансы».
// После входа восстанавливаем только по-прежнему актуальную ссылку или закреп.
watch(canFinance, (allowed) => {
  if (!allowed) {
    if (special.value === 'finance') {
      suppressNextHistoryPush();
      special.value = '';
    }
    return;
  }
  if ((readHash('view') || localStorage.getItem(HOME_KEY)) === 'finance'
    && urlDeepLinkRecordId() == null && !globalDetailOpen.value && !openingRecord.value) {
    suppressNextHistoryPush();
    selectSpecial('finance');
  }
});

watch(() => currentUser.value?.canFinance, (val) => {
  if (val !== undefined) {
    financeCheckDone.value = true;
    if (val === false) checkPendingDeniedFinanceHash();
  }
});

function applyViewHash(): void {
  suppressNextHistoryPush();
  // Без hash (первый вход, новая вкладка) открываем раздел, выбранный
  // стартовым, — а не всегда «Задачи».
  const fromHash = readHash('view');
  const raw = fromHash || localStorage.getItem(HOME_KEY);
  const m = raw ? /^([a-z][a-z0-9-]*)(?::([a-z0-9_-]+))?$/i.exec(raw) : null;
  if (!m || !m[1]) {
    if (fromHash) {
      void fallbackFromUnknownSection();
      return;
    }
    if (urlDeepLinkRecordId() == null) openRecordFromHash();
    return;
  }
  if (m[1] === 'type' && m[2]) {
    // Запись из адреса открывает сам список — рядом с собой (RecordsView,
    // restoreOpenCard). Глобальная карточка во всю ширину прятала список
    // после F5 (жучок №88).
    if (m[2] === 'ticket' && active.value === 'ticket' && special.value === 'knowledge') returnToTickets();
    else if (special.value !== '' || active.value !== m[2]) void selectType(m[2]);
    // Но у задач первым открывается задачник, а не список: он адрес не
    // читает, и ссылка #view=type:task&rec=<id> открывала просто раздел
    // (жучок №116, п. 5). Здесь карточку открываем сами — поверх задачника.
    // Путь /record/<id> главнее: ту запись откроет его обработчик.
    if (view.value !== 'list' && urlDeepLinkRecordId() == null) openRecordFromHash();
    return;
  }
  if ((VIEW_SPECIALS as readonly string[]).includes(m[1])) {
    const target = m[1] as ViewSpecial;
    if (target === 'finance' && !canFinance.value) {
      if (fromHash && financeCheckDone.value) {
        denySectionAccess('finance');
        return;
      }
      if (!fromHash) return;
    } else if (!canAccessSpecial(target)) {
      if (fromHash) {
        denySectionAccess(target);
        return;
      }
    } else {
      if (target === 'help') helpTopic.value = readHash('topic');
      selectSpecial(target);
    }
  } else if (fromHash) {
    void fallbackFromUnknownSection();
    return;
  }
  if (urlDeepLinkRecordId() == null) openRecordFromHash();
}

/**
 * Открыть запись, указанную в адресе (#…&rec=<id> или ?rec=<id>).
 *
 * Ссылку с rec= система выдаёт сама, но при загрузке страницы открывался
 * только список: карточку приходилось искать руками.
 */
function openRecordFromHash(): void {
  const id = readDeepLinkRecordId();
  if (id != null) openRecord(id, '', true, true);
}

// Срез задач у «Разработки» свой (по умолчанию все задачи доски).
watch(special, (value) => setTaskScopeArea(value === 'dev' ? 'dev' : 'default'), { immediate: true, flush: 'sync' });

// Флаг подавления pushState для восстановления URL, редиректов и откатов.
let suppressHistoryPush = false;
let justPushedHomeForSection = false;

function suppressNextHistoryPush(): void {
  suppressHistoryPush = true;
  void nextTick(() => { suppressHistoryPush = false; });
}

watch([special, active], ([nowSpecial, nowActive], [wasSpecial, wasActive]) => {
  const sectionChanged = nowSpecial !== wasSpecial || nowActive !== wasActive;
  const targetView = nowSpecial ? nowSpecial : `type:${nowActive}`;
  if (!sectionChangeForRecord && wasSpecial === 'help' && nowSpecial !== 'help') helpTopic.value = null;
  if (!sectionChangeForRecord && nowSpecial !== 'channels') channelWindow.value = undefined;
  const shouldPush = sectionChanged && !sectionChangeForRecord && !suppressHistoryPush && !justPushedHomeForSection;
  if (sectionChanged) justPushedHomeForSection = false;
  // Записываем view, очистку ключей покинутого раздела и tab одним шагом истории:
  // при пользовательском переходе пушим историю, чтобы «Назад/Вперёд» браузера
  // возвращали на прежний экран целиком (A1-01).
  transitionViewHash(targetView, {
    dropSection: !sectionChangeForRecord && wasSpecial && wasSpecial !== nowSpecial ? wasSpecial : null,
    dropTab: !sectionChangeForRecord && sectionChanged,
    push: shouldPush,
  });
});

/**
 * Убрать открытую карточку без возврата на прежний экран: человек сам выбрал,
 * куда идти. Путь /record/<id> и вкладка карточки уходят из адреса вместе с ней.
 */
function dropGlobalCard(): void {
  cancelRecordOpen();
  previouslyFocused = null;
  if (!globalDetailOpen.value) return;
  globalDetailOpen.value = false;
  recordPanel.value = 'standard';
  prevScreen = null;
  writeHash('tab', null);
  syncSectionTitle();
  if (window.location.pathname !== homePath()) {
    justPushedHomeForSection = true;
    void nextTick(() => { justPushedHomeForSection = false; });
  }
  pushHomePath();
}

/*
 * Переход в другой раздел закрывает открытую карточку: иначе она продолжала бы
 * перекрывать новый раздел.
 *
 * Следили только за `special`, а разделы типов («Задача», «Сделка», «Договор»)
 * различаются `active` при пустом `special`. Из карточки задачи по /record/<id>
 * клик «Сделка» менял хэш и фильтры слева, а в центре оставалась задача —
 * разделы смешивались (жучок №117).
 */
watch([special, active], ([nowSpecial, nowActive], [wasSpecial, wasActive]) => {
  if (sectionChangeForRecord) return;   // раздел переключило само открытие карточки
  if (nowSpecial !== wasSpecial || nowActive !== wasActive) dropGlobalCard();
});

/**
 * Клик по разделу в шапке — всегда уход из карточки, даже в раздел самой
 * записи: из карточки задачи «Задача» ведёт к списку задач, а не никуда.
 */
async function openNavTab(t: NavTab): Promise<void> {
  const before = currentScreenKey();
  const hadRecordPath = globalDetailOpen.value && window.location.pathname !== homePath();
  const res = await t.open();
  if (res === false || (before !== t.key && currentScreenKey() === before)) return;
  if (currentScreenKey() !== t.key) return;
  dropGlobalCard();
  justPushedHomeForSection = false;
  // Шапкой идут «с чистого листа»: ключи остальных разделов (в том числе
  // сохранённые на время карточки) из адреса уходят (жучок №152).
  prepareHeaderNavigation(t.key, { replace: hadRecordPath });
}

/*
 * «Недавние записи» из меню аватара открывают поиск: пустой запрос показывает
 * недавние первыми. Открывать его надо после того, как меню вернёт фокус на
 * аватар, иначе меню заберёт фокус у поля поиска.
 */
let openPaletteAfterMenu = false;
function openRecentFromMenu(): void {
  openPaletteAfterMenu = true;
}
function onAvatarMenuCloseAutoFocus(event: Event): void {
  if (!openPaletteAfterMenu) return;
  openPaletteAfterMenu = false;
  event.preventDefault();
  cmdOpen.value = true;
}

/** Разговор, развёрнутый из панели ✦ в раздел «Ассистент». */
const assistantChatId = ref<number | null>(null);
/**
 * Счётчик разворачиваний — ключ экрана «Ассистент»: каждое разворачивание
 * пересоздаёт экран, даже если он уже открыт. По номеру разговора ключ не
 * менялся бы, и повторное «во весь экран» ничего не делало.
 */
const assistantOpenSeq = ref(0);
// Ушли с экрана — разговор забыт: следующий вход по ссылке или со стартового
// экрана открывает чистый лист, а не разговор, развёрнутый когда-то раньше.
watch(special, (v) => {
  if (v !== 'assistant') assistantChatId.value = null;
  else aiAskOpen.value = false;
});
async function openAssistantFull(chatId: number | null): Promise<void> {
  aiAskOpen.value = false;
  if (!(await selectSpecial('assistant'))) return;
  assistantChatId.value = chatId;
  assistantOpenSeq.value += 1;
  dropGlobalCard();
  dropOtherSectionsHash('assistant');
}

/** Нажатие на группу — в её последний открытый раздел, без похода в список. */
function openNavGroup(g: NavGroup<NavTab>): void {
  const target = groupTarget(g, navLast.value[g.key]);
  if (target) openNavTab(target);
}

// Класс пункта фильтра в левой панели (UI-Kit v2.2 NavItem Sidebar).
function filterClass(isActive: boolean): string {
  return cn(
    'group flex w-full items-center gap-2.5 rounded-lg border px-2.5 py-1.5 text-sm transition-[background-color,border-color,color] motion-hover cursor-pointer outline-none focus-visible:focus-ring-inset active:bg-surface-selected',
    isActive
      ? 'border-[var(--v5b-selected-border)] bg-[var(--v5b-selected-bg)] text-text-accent font-medium'
      : 'border-transparent text-muted-foreground hover:bg-surface-hover hover:text-foreground',
  );
}
// Группа в верхней панели (UI-Kit v2.2 NavItem): активная подсвечена целиком
// токенами V5-B (--v5b-selected-bg/border + --color-text-accent), а клавиатурный фокус
// обрамляет всю split-вкладку без разрыва между названием и стрелкой и без обрезки скроллом.
function groupTabClass(isActive: boolean): string {
  return cn(
    'flex shrink-0 items-center rounded-lg border text-[13px] font-medium whitespace-nowrap transition-[background-color,border-color,color,box-shadow] motion-hover has-[:focus-visible]:focus-ring-inset',
    isActive
      ? 'border-[var(--v5b-selected-border)] bg-[var(--v5b-selected-bg)] text-text-accent'
      : 'border-transparent text-muted-foreground hover:bg-surface-hover hover:text-foreground',
  );
}

const overviewStore = useOverview();
const overviewCompactRail = computed(() => special.value === 'overview' && overviewStore.navCompact.value && !mobileRail.value);

// Левый рейл фильтров показываем только там, где есть боковая навигация
// (типы записей, почта, хроника, обзор). Для остальных разделов — без рейла.
// Свёрнутость левого рейла помним между сеансами: на узком экране он мешает,
// на широком — нужен, и каждый раз сворачивать заново утомительно.
const railCollapsed = ref(readRailCollapsed());

function readRailCollapsed(): boolean {
  try {
    return localStorage.getItem('avateam:leftRail:collapsed') === '1';
  } catch {
    return false;
  }
}

function toggleRail(): void {
  railCollapsed.value = !railCollapsed.value;
  try {
    localStorage.setItem('avateam:leftRail:collapsed', railCollapsed.value ? '1' : '0');
  } catch {
    // не смогли запомнить — не повод ломать интерфейс
  }
}

// Ширина левой панели: тянется за правую границу, двойной щелчок по ручке —
// обратно к ширине по умолчанию. Запоминается, как и свёрнутость.
const {
  width: railWidth, startResize: startRailResize, reset: resetRailWidth, onKey: onRailResizeKey,
} = useResizableWidth(RAIL_WIDTH_SPEC, 'right');

// На узких экранах (< 1024px) левый рейл («Обзор», «Хроника», «Почта», фильтры)
// автоматически уходит в выдвижную панель, не сжимая основное содержимое.
const narrowScreen = useMediaQuery('(max-width: 767px)');
const compactRailScreen = useMediaQuery('(max-width: 1023px)');
const mobileRail = computed(() =>
  compactRailScreen.value && (!special.value || special.value === 'mail' || special.value === 'overview' || special.value === 'chronicle'),
);
const filterTitle = computed(() => {
  if (special.value === 'mail') return t('Папки почты');
  if (special.value === 'overview') return t('Виджеты обзора');
  if (special.value === 'chronicle') return t('Фильтры хроники');
  return active.value === 'task' ? t('Фильтры задач') : t('Фильтры списка');
});
const mobileTasks = computed(() => narrowScreen.value && !special.value && active.value === 'task');
const mobileFiltersOpen = ref(false);
const filterTrigger = ref<HTMLElement | ComponentPublicInstance | null>(null);
watch([mobileRail, view, globalDetailOpen, active, special], () => { mobileFiltersOpen.value = false; });
watch(mobileFiltersOpen, (open) => {
  if (!open) {
    void nextTick(() => {
      const target = filterTrigger.value;
      const el = target instanceof HTMLElement ? target : (target?.$el instanceof HTMLElement ? target.$el : null);
      el?.focus();
    });
  }
});
const showLeftRail = computed(() => {
  // У задачника свои папки и своя мобильная панель внутри SingularityTasks.
  if (!special.value && view.value === 'tasks') return false;
  if (mobileRail.value) return !globalDetailOpen.value;
  return !special.value || special.value === 'mail' || special.value === 'chronicle' || special.value === 'overview';
});

// Списочная поверхность (RecordsView) сама управляет высотой/скроллом и Planfix-режимом
// «узкий рейл + широкая карточка», поэтому отдаём ей полную высоту без отступов/скролла.
const isListSurface = computed(
  () => !special.value && !['tasks', 'board', 'calendar', 'gantt', 'report'].includes(view.value),
);

/**
 * Стартовые данные одним запросом.
 *
 * Раньше это были три обращения, причём фильтры ждали ответа по типам: две
 * волны ожидания подряд, пока человек смотрит на пустой экран. Теперь всё
 * приходит разом, а повторный запрос фильтров нужен только если раздел
 * оказался другим.
 */
const loadingTypes = ref(false);
const loadTypesGuard = createLatestGuard();

async function loadTypes(): Promise<void> {
  const ticket = loadTypesGuard.begin();
  loadingTypes.value = true;
  try {
    /*
     * Фильтры из стартового ответа — только если раздел за это время не сменился.
     *
     * После F5 стартовый запрос уходил с разделом по умолчанию («Задачи»), а
     * следом хэш переключал раздел на «Сделки» и запрашивал её фильтры. Ответ
     * стартового запроса приходил позже и затирал их фильтрами задач — «Мои
     * фильтры» сделок после перезагрузки были пусты (жучок №152). Помечаем
     * запрос тем же маркером, что и loadViews: кто спросил последним, тот и прав.
     */
    const requested = active.value;
    viewsRequestFor = requested;
    const boot = await api.bootstrap(requested);
    if (!loadTypesGuard.isCurrent(ticket)) return;
    error.value = '';
    types.value = boot.objectTypes;
    teams.value = boot.teams;
    typesLoaded.value = true;

    if (special.value && !canAccessSpecial(special.value)) {
      await openFallbackScreen();
      return;
    }

    const known = types.value.some((x) => x.key === active.value);
    if (!known && special.value !== 'knowledge') {
      if (!special.value) {
        const hashView = readHash('view');
        const hadUnknownHashType = Boolean(hashView && /^type:([a-z0-9_-]+)$/i.test(hashView));
        if (hadUnknownHashType) {
          await fallbackFromUnknownSection();
        } else {
          await openFallbackScreen();
        }
      } else if (types.value[0]) {
        suppressNextHistoryPush();
        active.value = types.value[0].key;
      }
    } else if (viewsRequestFor === requested && active.value === requested) {
      savedViews.value = boot.views.filter((v) => !v.objectTypeKey || v.objectTypeKey === requested);
      viewsError.value = '';
    }
  } catch (e) {
    if (!loadTypesGuard.isCurrent(ticket)) return;
    if (!currentUser.value) {
      error.value = '';
      return;
    }
    error.value = humanizeError(e).message;
  } finally {
    if (loadTypesGuard.isCurrent(ticket)) loadingTypes.value = false;
  }
}

async function retryBootstrap(): Promise<void> {
  if (loadingTypes.value || !currentUser.value) return;
  await loadTypes();
  if (!error.value && currentUser.value) {
    void refreshMe().finally(() => {
      financeCheckDone.value = true;
      checkPendingDeniedFinanceHash();
      if (currentUser.value && special.value && !canAccessSpecial(special.value)) {
        void openFallbackScreen();
      }
    });
    if (projects.value.length === 0) void loadProjects();
    if (isStaffSession.value && !knowledgeAccess.value) void loadKnowledgeAccess();
    if (sectionOpen('mail')) startMailUnread();
  }
}

function onNetworkOnline(): void {
  if (error.value && !typesLoaded.value && currentUser.value) {
    void retryBootstrap();
  }
}

async function onLogout(): Promise<void> {
  profileOpen.value = false;
  helpOpen.value = false;
  helpTopic.value = null;
  helpDrawerMounted.value = false;
  loadTypesGuard.invalidate();
  loadingTypes.value = false;
  error.value = '';
  clearRecent();
  await logout();
  types.value = [];
  typesLoaded.value = false;
  teams.value = [];
  teamFilter.value = null;
  savedViews.value = [];
  suppressNextHistoryPush();
  special.value = '';
  active.value = 'task';
  filterExplicitlySelected.value = false;
}

watch(currentUser, (u, prev) => {
  if (u && !prev) {
    error.value = '';
    if (u.permissionRoleId === undefined) void refreshMe();
    void loadTypes();
  }
});

function closeDevPanelOnEscape(e: KeyboardEvent): void {
  if (e.defaultPrevented) return;
  if (!globalDetailOpen.value || !showDevRecordPanel.value) return;
  if (cmdOpen.value || bugDialogOpen.value || saveDialogOpen.value || passwordOpen.value || profileOpen.value || aiAskOpen.value || helpOpen.value) return;
  const aside = devPanelAsideRef.value;
  for (const dialog of document.querySelectorAll('[role="dialog"], [role="alertdialog"]')) {
    if (dialog !== aside) return;
  }
  if (document.querySelector('[data-reka-popper-content-wrapper]')) return;
  e.preventDefault();
  closeGlobalCard();
}

function onGlobalKeydown(e: KeyboardEvent): void {
  if ((e.metaKey || e.ctrlKey) && (e.code === 'KeyK' || (!e.code && (e.key === 'k' || e.key === 'K')))) {
    e.preventDefault();
    cmdOpen.value = true;
    return;
  }
  if (e.key === 'F1' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && currentUser.value) {
    e.preventDefault();
    if (e.repeat) return;
    if (helpOpen.value) {
      helpOpen.value = false;
      return;
    }
    if (whatsNew.open.value) {
      openHelpFromWhatsNew();
      return;
    }
    if (cmdOpen.value || bugDialogOpen.value || saveDialogOpen.value || passwordOpen.value || profileOpen.value || holidayDialogOpen.value) {
      return;
    }
    // Не открываем HelpDrawer (z-50) позади активного модального диалога (z-60).
    const aside = devPanelAsideRef.value;
    const blockingDialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')]
      .filter((el) => el !== aside);
    const hasAlertDialog = blockingDialogs.some((el) => el.getAttribute('role') === 'alertdialog');
    if (hasAlertDialog || blockingDialogs.length > (aiAskOpen.value ? 1 : 0)) return;
    toggleHelpDrawer();
    return;
  }
  if (e.key === 'Escape') closeDevPanelOnEscape(e);
}

// Назад/вперёд браузера: переоткрываем/закрываем карточку по адресной строке.
function onPopState(): void {
  if (currentUser.value) syncCardFromUrl();
}

function onHashChange(): void {
  if (!currentUser.value) return;
  const hashView = readHash('view');
  if (hashView === 'help') {
    helpTopic.value = readHash('topic');
  }
  const hashRec = urlDeepLinkRecordId();
  const curRec = globalDetailOpen.value ? globalDetailId.value : null;
  let kbChanged = false;
  if (hashView === 'knowledge') {
    const rawSpace = readHash('space');
    const nextSpace: KbSpace | null = rawSpace === 'wiki' || rawSpace === 'helpdesk' ? rawSpace : null;
    const rawArticle = readHash('article');
    const parsedArticle = rawArticle && /^\d+$/.test(rawArticle) ? Number(rawArticle) : null;
    const nextArticle = parsedArticle != null && Number.isSafeInteger(parsedArticle) && parsedArticle > 0 ? parsedArticle : null;
    kbChanged = nextSpace !== knowledgeSpace.value || nextArticle !== knowledgeArticleId.value;
  }
  if ((hashView && hashView !== currentScreenKey()) || hashRec !== curRec || kbChanged) {
    syncCardFromUrl();
  }
}

function onNavigationEvent(): void {
  if (!globalDetailOpen.value && readHash('rec') == null) {
    syncSectionTitle();
  }
}

function onLocaleChanged(): void {
  syncSectionTitle();
  if (!currentUser.value) return;
  void loadTypes();
  if (isStaffSession.value) void loadKnowledgeAccess();
}

// Возврат из Google OAuth: callback редиректит на /?calendar=google-connected|error.
function handleCalendarRedirect(): void {
  const url = new URL(window.location.href);
  const c = url.searchParams.get('calendar');
  if (!c) return;
  if (c === 'google-connected') toast.success(t('Google Calendar подключён'));
  else if (c === 'google-error') toast.error(t('Не удалось подключить Google Calendar'));
  url.searchParams.delete('calendar');
  window.history.replaceState(window.history.state, '', url);
}

onMounted(() => {
  applySavedDensity();
  // Состав разделов мог поменяться, пока вкладка была закрыта: сохранённая
  // копия пользователя об этом не знает, а меню должно быть честным.
  void refreshMe().finally(() => {
    financeCheckDone.value = true;
    checkPendingDeniedFinanceHash();
    if (currentUser.value && special.value && !canAccessSpecial(special.value)) {
      void openFallbackScreen();
    }
  });
  if (currentUser.value) {
    loadTypes();
    // Счётчик писем нужен и тем, кто в почту сегодня не заходил (жучок №67).
    if (sectionOpen('mail')) startMailUnread();
  }
  window.addEventListener('keydown', onGlobalKeydown);
  window.addEventListener('popstate', onPopState);
  window.addEventListener('hashchange', onHashChange);
  window.addEventListener('avateam:navigation', onNavigationEvent);
  window.addEventListener(LOCALE_CHANGED_EVENT, onLocaleChanged);
  window.addEventListener('resize', measureNavOverflow);
  window.addEventListener('online', onNetworkOnline);
  document.addEventListener('visibilitychange', onKnowledgeVisibilityChange);
  void nextTick(measureNavOverflow);
  handleCalendarRedirect();
  // Прямая ссылка /record/<id> сильнее сохранённого раздела.
  //
  // Иначе выходило так: карточка открывалась, следом applyViewHash переключал
  // раздел на стартовый, а смена раздела закрывает открытую карточку — и
  // человек по ссылке попадал в «Почту» с адресом «/». Раздел под запись
  // подберёт syncSectionToRecord, ему тип записи известен от сервера.
  if (urlDeepLinkRecordId() == null && !globalDetailOpen.value && !openingRecord.value) {
    applyViewHash(); // вернуть раздел, открытый до обновления страницы
  }
});

watch([() => currentUser.value?.id, isStaffSession], ([, staff]) => {
  knowledgeAccessRequest += 1;
  knowledgeSpaces.value = [];
  knowledgeSpace.value = null;
  knowledgeAccess.value = null;
  knowledgeAccessError.value = '';
  if (staff) void loadKnowledgeAccess();
  else if (currentUser.value && special.value === 'knowledge') {
    suppressNextHistoryPush();
    special.value = '';
  }
}, { immediate: true });
watch(onTicketScreen, (open) => { if (open) void loadKnowledgeAccess(); });

// Deep-link: чистый путь /record/<id> открывает карточку записи поверх любого
// экрана. immediate — срабатывает и если уже залогинен, и сразу после входа.
// Следим за id, а не за объектом: refreshMe() в onMounted кладёт новый объект
// того же пользователя, и watcher срабатывал второй раз — проекты, настройки
// вида и deep-link карточки грузились дважды на каждую загрузку (прод, 07.11.2026).
watch(() => currentUser.value?.id, (id) => {
  financeCheckDone.value = currentUser.value?.canFinance !== undefined;
  if (id == null) {
    whatsNew.reset();
    return;
  }
  void loadProjects();
  void applyServerUiPrefs();
  checkingNews.value = true;
  void whatsNew.check().finally(() => {
    if (currentUser.value?.id === id) checkingNews.value = false;
  });
  const rid = urlDeepLinkRecordId();
  if (rid == null) {
    if (readHash('view') === 'knowledge') applyViewHash();
    return;
  }
  /*
   * Раздел из адреса — ДО открытия карточки.
   *
   * Ссылка из «Разработки» несёт #view=dev. Если открыть запись раньше, чем
   * применён хэш, openRecord не увидит «Разработку», спросит тип у сервера и
   * утащит человека в «Задачи»: другой вид карточки, доски слева нет, а сам
   * хэш перезапишется на «view=type:task». Этот watcher срабатывает до
   * onMounted, поэтому раздел восстанавливаем здесь же.
   */
  if (readHash('view') != null) {
    sectionChangeForRecord = true;
    applyViewHash();
    void nextTick(() => { sectionChangeForRecord = false; });
  }
  void openRecordById(rid, true);
}, { immediate: true });

/*
 * Настройки вида — с сервера, поверх локального кэша.
 *
 * localStorage даёт мгновенную первую отрисовку, но он свой у каждого браузера:
 * тема, акцент, состав шапки и выбранная команда не переезжали на другое
 * устройство, а команда слетала даже после обновления вкладки.
 */
async function applyServerUiPrefs(): Promise<void> {
  const prefs = await loadUiPrefs();
  if (prefs.theme === 'light' || prefs.theme === 'dark' || prefs.theme === 'system') {
    setThemeMode(prefs.theme, false);
  }
  if (typeof prefs.accent === 'string' && prefs.accent) setAccent(prefs.accent, false);
  applyServerNavPrefs(prefs.navOrder, prefs.navHidden);
  applyServerBoardPrefs(prefs);
  if (prefs.teamId !== undefined) teamFilter.value = prefs.teamId ?? null;
}

onUnmounted(() => {
  document.removeEventListener('visibilitychange', onKnowledgeVisibilityChange);
  window.removeEventListener('keydown', onGlobalKeydown);
  window.removeEventListener('popstate', onPopState);
  window.removeEventListener('hashchange', onHashChange);
  window.removeEventListener('avateam:navigation', onNavigationEvent);
  window.removeEventListener(LOCALE_CHANGED_EVENT, onLocaleChanged);
  window.removeEventListener('resize', measureNavOverflow);
  window.removeEventListener('online', onNetworkOnline);
  stopMailUnread();
});

// Вход и выход: опрос писем начинается вместе с сессией и кончается вместе с
// ней — иначе после «Выйти» вкладка продолжала бы стучаться на сервер.
watch(currentUser, (user) => {
  if (user && sectionOpen('mail')) startMailUnread();
  else stopMailUnread();
});

// Состав вкладок меняется вместе с типами и правами — пересчитываем переполнение.
watch(navGroups, () => { void nextTick(measureNavOverflow); }, { deep: true });
</script>

<template>
  <LoginView v-if="!currentUser" />

  <div v-else class="app-shell flex flex-col overflow-hidden bg-background" :class="mobileRail || special === 'settings' ? 'h-dvh' : 'h-screen'">
    <a
      href="#main-content"
      class="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[var(--z-toast,100)] focus:rounded-lg focus:border focus:border-border focus:bg-surface-card focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-modal focus:outline-none focus-visible:focus-ring"
    >{{ t('Перейти к основному содержимому') }}</a>
    <!-- Тонкая оптическая линия V5-B по верхней кромке окна — связывает вход и рабочую систему -->
    <div class="app-brand-edge h-[2px] w-full shrink-0" aria-hidden="true" />
    <!-- ВЕРХНЯЯ ПАНЕЛЬ МОДУЛЕЙ (горизонтальная навигация, как в Planfix/TeamWox) -->
    <header class="flex h-[50px] shrink-0 items-center gap-1 border-b border-border/80 bg-sidebar/95 px-2 backdrop-blur-md sm:gap-1.5 sm:px-2.5">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        class="h-8 min-h-8 min-w-8 shrink-0 gap-2 rounded-md border-0 p-0 pr-0.5 text-sm font-extrabold tracking-tight text-foreground hover:bg-transparent active:bg-transparent sm:pr-1.5 sm:text-base [&_svg.ds-logo]:size-6 max-[420px]:[&_.ds-logo-wordmark]:hidden"
        :title="t('На стартовый раздел')"
        :aria-label="t('Team ERP — на стартовый раздел')"
        @click="goHome"
      >
        <AppLogo :size="24" wordmark />
      </Button>

      <!-- Группы разделов (nav-groups.ts). Нажатие на группу — её последний
           раздел, стрелка — список разделов. Порядок групп личный, перетаскиванием. -->
      <nav
        ref="navBarRef"
        :aria-label="t('Разделы')"
        class="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden py-1 -my-1"
      >
        <div
          v-for="g in navGroups"
          :key="g.key"
          :ref="(el) => setGroupEl(g.key, el)"
          :data-nav-key="g.key"
          :class="[groupTabClass(groupIsActive(g)), hiddenGroupKeys.includes(g.key) ? 'invisible' : '']"
        >
          <Button
            type="button"
            variant="ghost"
            size="xs"
            draggable="true"
            class="h-auto gap-1.5 rounded-none rounded-l-[5px] border-0 py-1 pl-2 text-[13px] font-medium text-inherit hover:bg-transparent focus-visible:outline-none! focus-visible:bg-surface-selected/60 active:bg-surface-selected/80 motion-safe:active:translate-y-0"
            :class="g.items.length > 1 ? 'pr-0.5' : 'rounded-r-[5px] pr-2'"
            :aria-current="groupIsActive(g) ? 'page' : undefined"
            :title="g.items.length > 1 ? `${g.label}: ${g.items.map((t) => t.label).join(', ')}` : undefined"
            @dragstart="dragGroup = g.key"
            @dragend="dragGroup = null"
            @dragover.prevent
            @drop.prevent="dragGroup ? dropGroup(dragGroup, g.key) : undefined"
            @click="openNavGroup(g)"
          >
            <!-- Значки разделов V5-B видны на всех ширинах окна; не поместившиеся
                 группы переносит в кнопку «Ещё» measureNavOverflow без обрезки. -->
            <span class="inline-flex shrink-0">
              <GlassIcon :name="g.items.length === 1 ? g.items[0]!.icon : glassIconForKey(g.key)" :size="16" />
            </span>
            {{ groupLabel(g) }}
            <!-- Непрочитанные письма — числом прямо на группе, как значок на
                 иконке приложения: письмо замечают, не заходя в почту. -->
            <span
              v-if="groupBadge(g) > 0"
              class="ml-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-xs font-semibold leading-none text-destructive-foreground"
              :title="t('Непрочитанных писем: {v0}', { v0: groupBadge(g) })"
            >{{ groupBadge(g) > 99 ? '99+' : groupBadge(g) }}</span>
          </Button>
          <DropdownMenu
            v-if="g.items.length > 1"
            :open="openNavMenuKey === g.key"
            :modal="false"
            @update:open="(v) => { openNavMenuKey = v ? g.key : (openNavMenuKey === g.key ? null : openNavMenuKey); }"
          >
            <DropdownMenuTrigger as-child>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="h-auto min-w-6 w-6 self-stretch rounded-none rounded-r-[5px] border-0 p-0 text-inherit opacity-75 hover:bg-surface-hover/80 hover:opacity-100 active:bg-surface-selected focus-visible:outline-none! focus-visible:bg-surface-selected/60 motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :aria-label="t('Разделы группы «{v0}»', { v0: g.label })"
                :title="t('Разделы группы «{v0}»', { v0: g.label })"
              >
                <ChevronDown class="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" :reference="groupEls[g.key]" class="w-56">
              <DropdownMenuItem
                v-for="t in g.items"
                :key="t.key"
                :class="t.isActive() ? 'bg-[var(--v5b-selected-bg)] text-text-accent' : ''"
                :aria-current="t.isActive() ? 'page' : undefined"
                @select="openNavTab(t)"
              >
                <GlassIcon :name="t.icon" :size="18" />
                <span class="flex-1">{{ t.label }}</span>
                <span
                  v-if="(t.badge?.() ?? 0) > 0"
                  class="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-xs font-semibold leading-none text-destructive-foreground"
                >{{ (t.badge?.() ?? 0) > 99 ? '99+' : t.badge?.() }}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <!-- Хвостовая зона сброса: перенос группы в самый конец панели — иначе
             сброс мимо группы (в пустое место) не срабатывал. -->
        <span
          class="min-w-3 flex-1 self-stretch"
          @dragover.prevent
          @drop.prevent="dragGroup ? dropGroup(dragGroup, null) : undefined"
        ></span>
      </nav>

      <!-- Группы, не поместившиеся в строку (узкое окно). Без этой кнопки они
           выглядели бы отсутствующими: полосы прокрутки не видно. -->
      <DropdownMenu v-if="hiddenGroups.length" v-model:open="overflowMenuOpen" :modal="false">
        <DropdownMenuTrigger as-child>
          <Button
            type="button"
            variant="outline"
            size="sm"
            :selected="Boolean(activeOverflowTab)"
            class="ml-0.5 shrink-0 gap-1 px-2 text-xs sm:ml-1"
            :aria-label="t('Ещё разделы ({v0})', { v0: hiddenGroups.length }) + (hiddenGroupsBadge > 0 ? t(', непрочитанных: {v0}', { v0: hiddenGroupsBadge }) : '') + (activeOverflowTab ? t(', открыт раздел «{v0}»', { v0: activeOverflowTab.label }) : '')"
            :title="t('Ещё разделы: {v0}', { v0: hiddenGroups.map((g) => groupLabel(g)).join(', ') })"
          >
            {{ t('Ещё') }} {{ hiddenGroups.length }}
            <span
              v-if="hiddenGroupsBadge > 0"
              class="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-xs font-semibold leading-none tabular-nums text-destructive-foreground"
            >{{ hiddenGroupsBadge > 99 ? '99+' : hiddenGroupsBadge }}</span>
            <ChevronDown class="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" class="w-56">
          <template v-for="(g, i) in hiddenGroups" :key="g.key">
            <DropdownMenuSeparator v-if="i > 0" />
            <DropdownMenuLabel v-if="g.items.length > 1" class="text-xs font-medium text-muted-foreground">{{ g.label }}</DropdownMenuLabel>
            <DropdownMenuItem
              v-for="t in g.items"
              :key="t.key"
              :aria-current="t.isActive() ? 'page' : undefined"
              :class="t.isActive() ? 'bg-[var(--v5b-selected-bg)] text-text-accent' : ''"
              @select="openNavTab(t)"
            >
              <GlassIcon :name="t.icon" :size="18" />
              <span class="flex-1 truncate">{{ t.label }}</span>
              <span
                v-if="(t.badge?.() ?? 0) > 0"
                class="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-xs font-semibold leading-none tabular-nums text-destructive-foreground"
              >{{ (t.badge?.() ?? 0) > 99 ? '99+' : t.badge?.() }}</span>
              <Check v-if="t.isActive()" class="size-4 shrink-0" aria-hidden="true" />
            </DropdownMenuItem>
          </template>
        </DropdownMenuContent>
      </DropdownMenu>

      <!-- правые инструменты -->
      <div class="flex shrink-0 items-center gap-0.5 pl-0.5 sm:gap-1 sm:pl-1">
        <div
          v-if="showWorkspace"
          class="hidden min-w-0 items-center gap-1 md:flex"
          :class="teamFilterDisabled ? 'cursor-not-allowed' : ''"
          :title="teamFilterTooltip"
        >
          <Select :key="currentLocale" :model-value="teamFilterStr" :disabled="teamFilterDisabled" @update:model-value="setTeamFilter">
            <SelectTrigger
              class="h-8 min-w-[8.5rem] w-auto max-w-[11rem] px-2.5 text-xs min-[1820px]:max-w-[12rem] [&>span]:truncate"
              :aria-label="teamFilterHint"
              :title="teamFilterTooltip"
            ><SelectValue :placeholder="t('Все команды')" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{{ t('Все команды') }}</SelectItem>
              <SelectItem v-for="t in teams" :key="t.id" :value="String(t.id)">{{ t.name }}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          class="min-w-0 shrink-0 gap-1.5 text-xs text-muted-foreground hover:text-foreground min-[1820px]:w-40 min-[1820px]:cursor-text min-[1820px]:justify-start min-[1820px]:border-control min-[1820px]:bg-surface-card min-[1820px]:px-2 min-[1820px]:hover:border-control-hover"
          :aria-label="t('Поиск везде (⌘K)')"
          :title="t('Поиск везде — ⌘K')"
          @click="cmdOpen = true"
        >
          <GlassIcon name="search" :size="20" />
          <!-- Раскрытие широкого поля и подписи «Спросить ИИ» вынесено на 1820 px,
               чтобы на 1440/1536/1680 px вкладки со значками не теснились (TEAM-029). -->
          <span class="hidden flex-1 truncate whitespace-nowrap text-left min-[1820px]:inline">{{ t('Поиск везде…') }}</span>
          <kbd class="hidden shrink-0 rounded border bg-muted px-1 py-0.5 text-xs font-medium min-[1820px]:inline">⌘K</kbd>
        </Button>

        <!-- Спросить ИИ: быстрый вопрос в панели справа, оттуда — во весь экран.
             Закрытый раздел «Ассистент» закрывает и /api/ai, поэтому кнопку
             без него не показываем: панель встретила бы человека отказом. -->
        <Button
          v-if="sectionOpen('assistant')"
          type="button"
          variant="ghost"
          size="icon-sm"
          :selected="special === 'assistant' || aiAskOpen"
          class="shrink-0 gap-1.5 text-muted-foreground hover:text-foreground min-[1820px]:w-auto min-[1820px]:px-2"
          :aria-pressed="special === 'assistant' || aiAskOpen"
          :aria-label="t('Спросить ИИ')"
          :title="t('Спросить ИИ')"
          @click="toggleAiAsk"
        >
          <GlassIcon name="ai" :size="22" />
          <span class="hidden text-xs font-medium whitespace-nowrap min-[1820px]:inline">{{ t('Спросить ИИ') }}</span>
        </Button>

        <!-- Справка по текущему разделу (F1). На узких экранах (< 1280 px) доступна в меню пользователя. -->
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          :selected="helpOpen || special === 'help'"
          class="hidden shrink-0 xl:inline-flex"
          :aria-pressed="helpOpen || special === 'help'"
          :aria-label="t('Справка (F1)')"
          :title="t('Справка — F1')"
          data-test="header-help-btn"
          @click="toggleHelpDrawer()"
        >
          <GlassIcon name="circle-question-mark" :size="22" />
        </Button>

        <!-- На узких экранах (< 1280 px) кнопка уходит в меню пользователя (UX-06),
             чтобы шапка не обрезала уведомления и аватар на 1000 px. -->
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          class="hidden shrink-0 xl:inline-flex"
          :aria-label="t('Сообщить о проблеме на экране')"
          :title="t('Сообщить о проблеме на экране')"
          :disabled="bugCapturing"
          @click="openBugReport()"
        >
          <Loader v-if="bugCapturing" class="size-4 animate-spin text-muted-foreground" />
          <GlassIcon v-else name="bug" :size="22" />
        </Button>

        <!-- Стартовый раздел, тема и недавние записи — в меню аватара
             (22.11.2026): три кнопки по 40 px отнимали место у разделов, а
             пользуются ими редко. Недавние показывает и поиск (⌘K). -->
        <NotificationBell
          ref="notifBellRef"
          :can-chronicle="sectionOpen('chronicle')"
          @open="openRecordById"
          @open-all="selectSpecial('chronicle')"
          @open-screen="onNotificationScreen"
        />

        <Button
          v-if="decorations"
          type="button"
          variant="ghost"
          size="icon-sm"
          class="hidden shrink-0 rounded-full sm:inline-flex"
          :style="{ backgroundColor: decorations.theme.color + '20' }"
          :title="t(decorations.theme.title) + t(' · Настроить для себя')"
          :aria-label="t('Праздничное оформление')"
          @click="holidayDialogOpen = true"
        >
          <GlassIcon name="sparkles" :size="20" />
        </Button>

        <!-- пользователь.
             Не модальное (GitLab #144): модальное меню закрывало от мыши и от
             дерева доступности всю страницу — «Настройки доски» под открытым
             меню не нажималась, первый клик только закрывал меню. Теперь клик
             мимо меню закрывает его и сразу срабатывает там, куда нажали. -->
        <DropdownMenu v-model:open="avatarMenuOpen" :modal="false">
          <DropdownMenuTrigger as-child :aria-label="t('Меню пользователя')">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              :aria-label="t('Меню пользователя')"
              :title="t('Меню пользователя')"
              class="relative ml-1 shrink-0 rounded-full p-0 hover:bg-transparent active:bg-transparent"
            >
              <UserAvatar :user-id="currentUser.id" :name="currentUser.name" :avatar-url="currentUser.avatarUrl" :avatar-version="currentUser.avatarVersion" class="size-8 cursor-pointer" />
              <!-- Есть непросмотренное в «Что нового» (одни исправления окно само не открывают). -->
              <span
                v-if="whatsNew.hasUnseen.value"
                class="pointer-events-none absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-background bg-primary"
                :title="t('Есть что нового')"
              ><span class="sr-only">{{ t('Есть что нового') }}</span></span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" class="w-64" @close-auto-focus="onAvatarMenuCloseAutoFocus">
            <DropdownMenuLabel>
              <div class="truncate font-medium text-foreground">{{ currentUser.name }}</div>
              <div class="truncate text-xs font-normal text-muted-foreground">{{ currentUser.role }}</div>
            </DropdownMenuLabel>
            <template v-if="showWorkspace">
              <DropdownMenuSeparator class="md:hidden" />
              <DropdownMenuLabel class="text-xs font-medium text-muted-foreground md:hidden">
                {{ teamFilterDisabled ? t('Команда (не применяется здесь)') : t('Команда') }}
              </DropdownMenuLabel>
              <DropdownMenuItem
                :disabled="teamFilterDisabled"
                :class="cn('md:hidden', teamFilter == null ? 'bg-[var(--v5b-selected-bg)] text-text-accent' : '')"
                @select="setTeamFilter('all')"
              >
                <GlassIcon name="users" :size="18" />
                <span class="flex-1 truncate">{{ t('Все команды') }}</span>
                <Check v-if="teamFilter == null" class="size-4 shrink-0" aria-hidden="true" />
              </DropdownMenuItem>
              <DropdownMenuItem
                v-for="t in teams"
                :key="`mobile-team-${t.id}`"
                :disabled="teamFilterDisabled"
                :class="cn('md:hidden', teamFilter === t.id ? 'bg-[var(--v5b-selected-bg)] text-text-accent' : '')"
                @select="setTeamFilter(String(t.id))"
              >
                <GlassIcon name="users" :size="18" />
                <span class="flex-1 truncate">{{ t.name }}</span>
                <Check v-if="teamFilter === t.id" class="size-4 shrink-0" aria-hidden="true" />
              </DropdownMenuItem>
            </template>
            <DropdownMenuSeparator />
            <DropdownMenuItem @select="profileOpen = true">
              <GlassIcon name="users" :size="18" /> <span class="flex-1">{{ t('Мой профиль') }}</span>
            </DropdownMenuItem>
            <DropdownMenuItem @select="openWhatsNewFromMenu()">
              <GlassIcon name="ai" :size="18" /> <span class="flex-1">{{ t('Что нового') }}</span>
              <span v-if="whatsNew.hasUnseen.value" class="size-2 rounded-full bg-primary" :aria-label="t('Есть непросмотренное')" />
            </DropdownMenuItem>
            <DropdownMenuItem @select="toggleHelpDrawer()">
              <GlassIcon name="circle-question-mark" :size="18" /> <span class="flex-1">{{ t('Справка') }}</span>
              <kbd class="rounded border bg-muted px-1 text-xs font-medium text-muted-foreground">F1</kbd>
            </DropdownMenuItem>
            <DropdownMenuItem @select="selectSpecial('about')">
              <GlassIcon name="info" :size="18" /> <span class="flex-1">{{ t('О программе') }}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <!-- Недавние живут в поиске: пустой запрос показывает их первыми. -->
            <DropdownMenuItem @select="openRecentFromMenu">
              <GlassIcon name="history" :size="18" /> <span class="flex-1">{{ t('Недавние записи') }}</span>
              <kbd class="rounded border bg-muted px-1 text-xs font-medium text-muted-foreground">⌘K</kbd>
            </DropdownMenuItem>
            <!-- Стартовый — раздел, который открывается при входе. -->
            <DropdownMenuItem :title="t('Раздел, который открывается при входе')" @select="setHomeScreen">
              <GlassIcon name="pin" :size="18" />
              <span class="flex-1">{{ isHomePinned ? t('Отменить стартовый раздел') : t('Сделать раздел стартовым') }}</span>
            </DropdownMenuItem>
            <DropdownMenuItem v-if="activeHoliday" @select="holidayDialogOpen = true">
              <GlassIcon name="sparkles" :size="18" /> {{ t('Праздничное оформление') }} </DropdownMenuItem>
            <DropdownMenuItem @select="toggleTheme">
              <GlassIcon :name="isDark ? 'sun' : 'moon'" :size="18" />
              <span class="flex-1">{{ isDark ? t('Светлая тема') : t('Тёмная тема') }}</span>
            </DropdownMenuItem>
            <div class="flex items-center gap-2 px-2.5 py-1.5 text-sm" data-test="menu-language-row">
              <GlassIcon name="globe" :size="18" />
              <span class="flex-1 text-foreground">{{ t('Язык') }}</span>
              <LanguageSwitcher size="xs" />
            </div>
            <DropdownMenuItem :disabled="bugCapturing" @select="openBugReport()">
              <Loader v-if="bugCapturing" class="size-4 animate-spin text-muted-foreground" />
              <GlassIcon v-else name="bug" :size="18" />
              <span class="flex-1">{{ t('Сообщить о проблеме') }}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <!-- Администрирование и настройки живут ещё и здесь: вкладки шапки
                 при полном наборе разделов не влезают по ширине и уезжают за
                 правый край (полоса прокрутки скрыта), а «Админ» стоит в конце
                 и пропадает первым. Здесь ширина ни при чём. -->
            <DropdownMenuItem v-if="canConfigure && sectionOpen('admin')" @select="selectSpecial('admin')">
              <GlassIcon name="shield" :size="18" /> <span class="flex-1">{{ t('Администрирование') }}</span>
            </DropdownMenuItem>
            <DropdownMenuItem v-if="canConfigure" @select="selectSpecial('ui-kit')">
              <GlassIcon name="sparkles" :size="18" /> <span class="flex-1">{{ t('UI-Kit витрина') }}</span>
            </DropdownMenuItem>
            <!-- Настройки открыты всем: там личные — тема, вкладки, уведомления,
                 свои ящики. Платформенные внутри показываются по роли. -->
            <DropdownMenuItem v-if="sectionOpen('settings')" @select="selectSpecial('settings')">
              <GlassIcon name="settings" :size="18" /> <span class="flex-1">{{ t('Настройки') }}</span>
            </DropdownMenuItem>
            <DropdownMenuItem @select="selectSpecial('trash')">
              <GlassIcon name="trash" :size="18" /> <span class="flex-1">{{ t('Корзина') }}</span>
            </DropdownMenuItem>
            <DropdownMenuItem @select="passwordOpen = true">
              <GlassIcon name="key" :size="18" /> <span class="flex-1">{{ t('Сменить пароль') }}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem @select="onLogout">
              <GlassIcon name="logout" :size="18" /> <span class="flex-1">{{ t('Выход') }}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>

    <!-- ТЕЛО: левый рейл фильтров + рабочая область -->
    <div :key="currentLocale" class="flex min-h-0 flex-1">
      <!-- ЛЕВЫЙ РЕЙЛ: фильтры/планировщики -->
      <!-- Свёрнутый рейл: узкая полоса с кнопкой развернуть. -->
      <div
        v-if="showLeftRail && !mobileRail && railCollapsed"
        class="flex w-9 shrink-0 flex-col items-center border-r border-border bg-sidebar py-2"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          class="text-muted-foreground hover:text-foreground"
          :title="t('Развернуть фильтры')"
          :aria-label="t('Развернуть фильтры')"
          @click="toggleRail"
        >
          <PanelLeftOpen class="size-4" />
        </Button>
      </div>

      <TaskFilterPanel v-else-if="showLeftRail" v-model:open="mobileFiltersOpen" :mobile="mobileRail" :title="filterTitle" :task-scope="mobileTasks">
      <aside :aria-label="filterTitle" class="flex shrink-0 flex-col transition-[width] duration-150" :class="mobileRail ? '' : 'overflow-y-auto border-r border-border bg-sidebar'" :style="mobileRail ? undefined : { width: overviewCompactRail ? '52px' : `${railWidth}px` }">
        <div v-if="!mobileRail && special !== 'overview'" class="flex items-center justify-end px-2 pt-2">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="text-muted-foreground hover:text-foreground"
            :title="t('Свернуть фильтры')"
            :aria-label="t('Свернуть фильтры')"
            @click="toggleRail"
          >
            <PanelLeftClose class="size-4" />
          </Button>
        </div>

      <!-- Список фильтров: только для выбранного ТИПА (не special).
           В задачнике («Сегодня», «Планы», «Все» — свои папки со своими
           счётчиками) фильтры не показываем: на экране оказывались два
           «Сегодня» и два «Все» с разными числами, и понять, какое из них
           отвечает на вопрос «сколько у меня на сегодня», было нельзя. -->
      <nav v-if="!special" :aria-label="filterTitle" class="flex-1 space-y-0.5 overflow-y-auto px-2.5 py-1">
        <div class="px-2 pb-1.5 pt-2 text-[12px] font-medium text-muted-foreground">{{ t('Фильтры') }}</div>
        <Button
          v-for="f in systemFilters" :key="f.id"
          type="button"
          variant="ghost"
          size="sm"
          :selected="isFilterActive(f.id)"
          :class="cn('h-auto justify-start font-normal motion-safe:active:translate-y-0', filterClass(isFilterActive(f.id)))"
          :aria-current="isFilterActive(f.id) ? 'true' : undefined"
          @click="selectSystemFilter(f.id)"
        >
          <GlassIcon :name="filterGlassIcon(f)" :size="19" />
          <span class="flex-1 truncate text-left">{{ f.name }}</span>
          <span
            v-if="queueCountOf(f.id) != null"
            class="shrink-0 rounded-full px-1.5 text-xs tabular-nums"
            :class="ALARM_PRESETS.has(f.id) && queueCountOf(f.id)! > 0 ? 'bg-[var(--tone-danger-bg)] font-semibold text-[var(--tone-danger-fg)]' : 'text-muted-foreground'"
          >{{ queueCountOf(f.id) }}</span>
        </Button>


        <div class="px-2 pb-1.5 pt-4 text-[12px] font-medium text-muted-foreground">{{ t('Мои фильтры') }}</div>
        <div v-if="viewsError" class="px-2 py-1 text-xs text-destructive" role="alert"> {{ t('Не удалось загрузить фильтры:') }} {{ viewsError }}
          <Button type="button" variant="link" size="xs" class="ml-1 h-auto p-0 text-xs font-normal text-current underline" @click="loadViews(active)">{{ t('Повторить') }}</Button>
        </div>
        <div v-else-if="!savedViews.length" class="px-2 py-1 text-xs text-muted-foreground">{{ t('Нет сохранённых') }}</div>
        <div
          v-for="sv in savedViews" :key="sv.id"
          :class="filterClass(isFilterActive(`saved:${sv.id}`))"
          :aria-current="isFilterActive(`saved:${sv.id}`) ? 'true' : undefined"
        >
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto min-w-0 flex-1 justify-start gap-2.5 border-0 p-0 text-left text-sm font-normal text-inherit hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
            @click="selectSavedFilter(sv)"
          >
            <GlassIcon name="filter" :size="18" />
            <span class="flex-1 truncate">{{ sv.name }}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="size-6 shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100 max-md:size-8 max-md:p-2 max-md:opacity-100 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :title="t('Настройки фильтра')"
            :aria-label="t('Настройки фильтра')"
            @click.stop="openEditFilter(sv)"
          >
            <SlidersHorizontal class="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="size-6 shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100 max-md:size-8 max-md:p-2 max-md:opacity-100 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :title="t('Удалить фильтр')"
            :aria-label="t('Удалить фильтр')"
            @click.stop="removeSavedFilter(sv)"
          >
            <Trash2 class="size-3.5" />
          </Button>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="mt-1 w-full justify-start gap-2 px-2.5 text-sm font-normal text-primary hover:bg-primary/10 hover:text-primary"
          @click="openSaveDialog"
        >
          <Plus class="size-4 shrink-0" /> <span>{{ t('Сохранить текущий фильтр') }}</span>
        </Button>
      </nav>
      <!-- Папки почты живут в левой панели приложения, как фильтры для модулей -->
      <div v-else-if="special === 'mail'" class="min-h-0 flex-1 overflow-y-auto px-2.5 py-2">
        <MailFolders @select="mobileFiltersOpen = false" />
      </div>
      <!-- Фильтры хроники в левой панели приложения -->
      <div v-else-if="special === 'chronicle'" class="min-h-0 flex-1 overflow-y-auto px-2.5 py-2">
        <ChronicleFilters />
      </div>
      <!-- Панель управления дашбордом «Обзор» -->
      <div v-else-if="special === 'overview'" class="min-h-0 flex-1 overflow-y-auto" :class="overviewCompactRail ? 'px-1 py-2' : 'px-2.5 py-2'">
        <OverviewNav :compact="mobileRail ? false : null" />
      </div>
      </aside>
      </TaskFilterPanel>
      <!-- Ручка ширины левой панели: тянуть мышью, стрелки с клавиатуры,
           двойной щелчок — ширина по умолчанию. Места не занимает (-mx-1). -->
      <div
        v-if="showLeftRail && !mobileRail && !railCollapsed && !overviewCompactRail"
        role="separator"
        aria-orientation="vertical"
        :aria-label="t('Ширина панели')"
        :aria-valuemin="RAIL_WIDTH_SPEC.min"
        :aria-valuemax="RAIL_WIDTH_SPEC.max"
        :aria-valuenow="railWidth"
        tabindex="0"
        :title="t('Потяните, чтобы изменить ширину; двойной щелчок — как было')"
        class="relative z-10 -mx-1 w-2 shrink-0 cursor-col-resize transition-colors hover:bg-primary/25 focus-visible:bg-primary/30 focus-visible:outline-none"
        @pointerdown="startRailResize"
        @dblclick="resetRailWidth"
        @keydown="onRailResizeKey"
      ></div>

      <!-- РАБОЧАЯ ОБЛАСТЬ -->
      <div class="flex min-w-0 flex-1 flex-col">
        <div v-if="(!special && (!globalDetailOpen || showDevRecordPanel)) || (mobileRail && showLeftRail)" class="flex items-center gap-1.5 border-b border-border/80 bg-card/90 py-2 backdrop-blur-sm" :class="mobileRail ? 'px-2' : 'px-5'">
        <Button
          v-if="mobileTasks || (mobileRail && showLeftRail)"
          ref="filterTrigger"
          type="button"
          variant="outline"
          size="sm"
          :aria-label="filterTitle"
          aria-haspopup="dialog"
          :aria-expanded="mobileFiltersOpen"
          class="h-10 shrink-0 gap-2 px-2.5 text-sm [&_svg:not(.v5b-glass-icon)]:size-5"
          @click="mobileFiltersOpen = true"
        ><PanelLeftOpen class="size-5" /><span v-if="special === 'mail' || special === 'overview' || special === 'chronicle'">{{ filterTitle }}</span></Button>
        <SegmentedControl
          v-if="!special"
          v-model="view"
          :options="viewSegmentedOptions"
          mode="tab"
          size="sm"
          :aria-label="t('Вид отображения')"
          class="min-w-0 flex-nowrap overflow-x-auto [&>button]:shrink-0 [&>button]:focus-visible:focus-ring-inset"
        />
        <!-- «Чьи задачи» — фильтр экрана, а не всего приложения: из шапки он
             переехал сюда, в строку вида (22.11.2026). В шапке он занимал
             170 px, и на экране задач при 1440 px помещалось 5 групп из 9.
             Календарь, «Разработка» и «Обзор» держат его в своих панелях. -->
        <TaskScopePicker v-if="!special && active === 'task' && !mobileTasks" :key="currentUser?.id" class="ml-auto" />
      </div>

      <!-- Открытая по ссылке запись занимает всю рабочую область: перекрывать
           ею чужой список неправильно — это отдельный экран, а не окно. -->
      <main
        v-if="showGlobalDetailPanel"
        :id="showGlobalDetailPanel ? 'main-content' : undefined"
        tabindex="-1"
        class="min-h-0 flex-1 overflow-hidden bg-card outline-none"
      >
        <RecordDetailPanel
          :record-id="globalDetailId!"
          @close="closeGlobalCard()"
          @open-record="(id) => openRecord(id, '')"
          @open-mail="openMailMessage"
          @updated="() => {}"
        />
      </main>

      <main
        v-if="!showGlobalDetailPanel || preserveUnderGlobalCard"
        v-show="!showGlobalDetailPanel"
        :id="!showGlobalDetailPanel ? 'main-content' : undefined"
        tabindex="-1"
        :class="cn(mainAreaClass, 'outline-none')"
        @pointerdown="onMainPointerDown"
      >
        <EditionBanner @open-license="writeHash('s', 'edition'); selectSpecial('settings')" />
        <Banner
          v-if="error"
          tone="danger"
          data-test="app-bootstrap-error"
          :class="isListSurface || special === 'documents' || special === 'help' || special === 'ui-kit' ? 'm-4' : 'mb-3'"
        >
          {{ error }}
          <template #actions>
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-test="app-bootstrap-retry"
              :disabled="loadingTypes"
              @click="retryBootstrap"
            >
              {{ t('Повторить') }}
            </Button>
          </template>
        </Banner>
        <OverviewDashboard v-else-if="special === 'overview'" :team-id="teamFilter" :team-name="teams.find(t => t.id === teamFilter)?.name" @open-record="(id) => openRecord(id, '')" @navigate="onDashboardNavigate" @open-calendar="openOverviewCalendar" @open-channels="openOverviewChannels" />
        <ChronicleView v-else-if="special === 'chronicle'" :team-id="teamFilter" @open-record="(id) => openRecord(id, '')" />
        <AiAssistantView
          v-else-if="special === 'assistant'"
          :key="assistantOpenSeq"
          :initial-chat-id="assistantChatId"
          @open-record="(id) => openRecord(id, '', false, true)"
          @open-wiki="(id, space) => openWikiPage(id, space)"
        />
        <ReportsView v-else-if="special === 'reports'" @open-record="(id) => openRecord(id, '', false, true)" />
        <FinanceView v-else-if="special === 'finance' && canFinance" :prepare-task="canOpenTasks ? prepareTask : undefined"
          @open-record="(id) => openRecord(id, '', false, true)" />
        <UpgradeNotice v-else-if="special === 'finance' && !hasCapability('finance.onec')" capability="finance.onec" />
        <!-- Карточка открывается поверх почты, а раздел определяется по самой
             записи: задача, созданная из письма, уводила в список контактов —
             тип был прибит как 'contact'. -->
        <DocumentWorkflowView v-else-if="special === 'documents'" :team-id="teamFilter" @open-record="(id) => openRecord(id, '', false, true)" @open-templates="openDocumentTemplates" />
        <MailView v-else-if="special === 'mail'" @open-record="(id) => openRecord(id, '', false, true)" />
        <HelpdeskKnowledgeView
          v-else-if="special === 'knowledge'"
          :spaces="knowledgeSpaces"
          :access="knowledgeAccess"
          :access-error="knowledgeAccessError"
          :initial-space="knowledgeSpace"
          :initial-page-id="knowledgeArticleId"
          :teams="teams"
          :can-return-to-tickets="types.some((type) => type.key === 'ticket')"
          @access-changed="updateKnowledgeAccess"
          @retry-access="loadKnowledgeAccess"
          @open-tickets="returnToTickets"
          @open-record="(id) => openRecord(id, '', false, true)"
          @article-navigated="knowledgeArticleId = $event"
          @space-changed="knowledgeSpace = $event"
        />
        <DevBoardView
          v-else-if="special === 'dev'"
          :changed-at="devRecordChangedAt"
          :wiki-open="wikiOpen"
          @open-record="(id) => openRecord(id, 'task', false, true)"
        />
        <!-- keepSection: задача из события открывается поверх календаря, и
             раздел в адресе остаётся календарным — вместе с видом и датой. -->
        <CalendarGrid v-else-if="special === 'calendar'" :key="calendarKey" :team-id="teamFilter" @open-record="(id) => openRecord(id, '', false, true)" />
        <AdminView v-else-if="special === 'admin'" :initial-tab="adminTab" @open-record="(id) => openRecord(id, '', false, true)" />
        <SettingsView v-else-if="special === 'settings'" :admin-available="canConfigure && sectionOpen('admin')" @open-admin="openAdminScreen('users')" />
        <ChannelsView v-else-if="special === 'channels'" :team-id="teamFilter" :overview-window="channelWindow" @open-record="(id) => openRecord(id, '', false, true)" @open-settings="(screen) => { writeHash('s', screen); selectSpecial('settings'); }" />
        <TrashView v-else-if="special === 'trash'" @open-record="(id) => openRecord(id, '', false, true)" />
        <HelpCenterView
          v-else-if="special === 'help'"
          :initial-topic="helpTopic"
          :is-section-open="isHelpSectionOpen"
          :can-open-screen="canOpenHelpScreen"
          :can-open-knowledge="canOpenKnowledge"
          :can-open-ai="sectionOpen('assistant')"
          @topic-change="onHelpTopicChange"
          @open-about="selectSpecial('about')"
          @open-knowledge="openKnowledge"
          @open-ai="toggleAiAsk"
          @report-bug="openBugReport()"
          @open-screen="openScreenFromHelp"
        />
        <AboutView v-else-if="special === 'about'" />
        <UiKitShowcaseView v-else-if="special === 'ui-kit' && canConfigure" />
        <div v-else-if="!typesLoaded" class="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground" role="status">
          <Loader class="size-4 animate-spin" aria-hidden="true" /> {{ t('Загружаем раздел…') }} </div>
        <div v-else-if="!activeType" class="flex items-center justify-center py-16 text-sm text-muted-foreground"> {{ t('Нет доступных разделов для отображения.') }} </div>
        <SingularityTasks v-else-if="view === 'tasks'" :mobile="mobileTasks" v-model:filters-open="mobileFiltersOpen" :team-id="teamFilter" :filter="showLeftRail ? activeConditions : undefined" :key="'tasks'"
          @open-record="(id, typeKey) => openRecord(id, typeKey)" />
        <KanbanView v-else-if="view === 'board'" :object-type-key="active" :team-id="teamFilter" :filter="activeConditions" :key="'board-' + active"
          @open-record="(id, typeKey) => openRecord(id, typeKey)" @open-mail="openMailMessage" />
        <CalendarView v-else-if="view === 'calendar'" :object-type-key="active" :team-id="teamFilter" :filter="activeConditions" :key="'cal-' + active"
          @open-record="(id, typeKey) => openRecord(id, typeKey)" />
        <GanttView v-else-if="view === 'gantt'" :object-type-key="active" :team-id="teamFilter" :filter="activeConditions" :key="'gantt-' + active"
          @open-record="(id, typeKey) => openRecord(id, typeKey)" />
        <FunnelReport v-else-if="view === 'report'" :object-type-key="active" :team-id="teamFilter" :key="'rep-' + active" />
        <RecordsView v-else :object-type-key="active" :team-id="teamFilter" :filter="activeConditions" :key="'list-' + active"
          :task-draft-title="taskDraftTitle" @draft-opened="taskDraftTitle = ''"
          @open-record="(id, typeKey) => openRecord(id, typeKey)" @open-mail="openMailMessage" @queue-counts="queueCounts = $event" />
      </main>

      <!-- В «Разработке» карточка — панель поверх доски, как в Weeek: слева
           остаются проекты и доска, щелчок по другой карточке меняет запись.
           «Развернуть» расширяет ту же панель во всю ширину: это один и тот же
           вид, просто шире. Прежде кнопка подменяла панель полной карточкой —
           другой порядок полей, другие вкладки, и человек терял из виду то,
           на что смотрел. -->
      <aside
        v-if="globalDetailOpen && globalDetailId != null && showDevRecordPanel"
        ref="devPanelAsideRef"
        role="dialog"
        aria-modal="true"
        :aria-label="t('Карточка задачи')"
        tabindex="-1"
        :class="devFullCard
          ? 'fixed inset-0 z-[var(--z-drawer,50)] flex flex-row overflow-hidden bg-card outline-none'
          : 'fixed inset-y-0 right-0 z-[var(--z-drawer,50)] flex flex-row overflow-hidden border-l border-border bg-card shadow-2xl outline-none'"
        :style="devFullCard ? undefined : { width: `min(${cardWidth}px, 95vw)` }"
        @keydown.esc="closeDevPanelOnEscape"
        @keydown.tab="onDevPanelTab"
      >
        <!-- Ручка ресайза: общая граница панелей, курсор захватывается,
             выделение текста на время перетаскивания отключено. -->
        <div
          v-if="!devFullCard"
          role="separator"
          aria-orientation="vertical"
          :aria-label="t('Ширина карточки задачи')"
          :aria-valuemin="CARD_WIDTH_MIN"
          :aria-valuemax="currentCardWidthMax()"
          :aria-valuenow="cardWidth"
          tabindex="0"
          class="panel-resize-handle relative z-10 flex w-2.5 shrink-0 cursor-col-resize items-center justify-center focus-visible:bg-primary/30 focus-visible:outline-none"
          :title="t('Потяните или используйте стрелки ←/→, чтобы изменить ширину; двойной щелчок — как было')"
          @pointerdown="startCardResize"
          @dblclick="resetCardWidth"
          @keydown="onCardResizeKey"
        >
          <!-- невидимый вынос на 6px влево: за ручку легко схватиться -->
          <span class="absolute -left-1.5 top-0 h-full w-1.5" @pointerdown.stop="startCardResize"></span>
        </div>
        <div class="min-w-0 flex-1 overflow-hidden">
          <DevTaskPanel
            :record-id="globalDetailId"
            :expanded="devFullCard"
            @close="closeGlobalCard()"
            @open-record="openRecordById"
            @toggle-expand="devFullCard = !devFullCard"
            @updated="devRecordChangedAt = Date.now()"
          />
        </div>
      </aside>
      <div
        v-if="openingRecord"
        role="status"
        class="pointer-events-none fixed right-4 top-14 z-[var(--z-popover,70)] flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-sm text-muted-foreground shadow-card"
      >
        <HolidayLoader v-if="decorations" v-bind="decorations" class="size-5" />
        <Loader v-else class="size-4 animate-spin" aria-hidden="true" /> {{ t('Открываем карточку…') }} </div>
      </div>
    </div>
  </div>

  <WinterLights v-if="decorations?.theme.effect === 'snow'" />
  <HolidayEffects v-if="decorations?.preferences.mode === 'festive' && decorations.theme.effect !== 'none'" v-bind="decorations" />

  <!-- Мини-диалог: сохранить текущий фильтр как планировщик -->
  <Dialog v-model:open="saveDialogOpen">
    <DialogContent class="w-[min(30rem,calc(100vw-2rem))] max-w-none">
      <DialogHeader><DialogTitle>{{ t('Сохранить фильтр') }}</DialogTitle></DialogHeader>
      <form class="flex flex-col gap-3" @submit.prevent="submitSaveFilter">
        <Input v-model="saveName" :placeholder="t('Название фильтра')" :aria-label="t('Название фильтра')" autofocus />

        <div class="grid gap-2.5 pt-1 text-sm">
          <div class="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2">
            <span class="text-muted-foreground">{{ t('Статус') }}</span>
            <Select
              :model-value="draft.statusState ?? 'open'"
              @update:model-value="(v) => { if (v != null) draft.statusState = String(v) as FilterConditions['statusState']; }"
            >
              <SelectTrigger :aria-label="t('Статус')" class="w-full min-w-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="open">{{ t('Открытые') }}</SelectItem>
                <SelectItem value="done">{{ t('Завершённые') }}</SelectItem>
                <SelectItem value="all">{{ t('Любые') }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2">
            <span class="text-muted-foreground">{{ t('Срок') }}</span>
            <Select
              :model-value="draft.due ?? 'any'"
              @update:model-value="(v) => { draft.due = v === 'any' || v == null ? undefined : String(v) as FilterConditions['due']; }"
            >
              <SelectTrigger :aria-label="t('Срок')" class="w-full min-w-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="any">{{ t('любой') }}</SelectItem>
                <SelectItem value="overdue">{{ t('просрочено') }}</SelectItem>
                <SelectItem value="today">{{ t('сегодня') }}</SelectItem>
                <SelectItem value="week">{{ t('на неделе') }}</SelectItem>
                <SelectItem value="none">{{ t('без срока') }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="grid grid-cols-[6rem_minmax(0,1fr)] items-start gap-2">
            <span class="pt-2 text-muted-foreground">{{ t('Проект') }}</span>
            <div class="min-w-0">
              <!-- Проектов сотни, поэтому не список, а поиск по буквам с выбором
                   нескольких: выпадающий перечень целиком просматривать нельзя. -->
              <Input v-model="projectQuery" :placeholder="t('начните вводить название')" :aria-label="t('Поиск проекта')" class="w-full min-w-0" />
              <div v-if="pickedProjects.length" class="mt-1.5 flex flex-wrap gap-1">
                <Button
                  v-for="pr in pickedProjects" :key="pr.id"
                  type="button"
                  variant="secondary"
                  size="xs"
                  :selected="true"
                  class="h-auto max-w-full gap-1 rounded-md px-1.5 py-0.5 text-xs font-normal [&_svg:not(.v5b-glass-icon)]:size-3"
                  :title="t('Убрать из фильтра')"
                  @click="toggleProject(pr.id)"
                >
                  <span class="truncate">{{ pr.title }}</span>
                  <X class="size-3 shrink-0" />
                </Button>
              </div>
              <div v-if="projectQuery.trim()" class="mt-1.5 max-h-40 overflow-y-auto rounded-md border border-border">
                <Button
                  v-for="pr in projectMatches" :key="pr.id"
                  type="button"
                  variant="ghost"
                  size="xs"
                  :selected="(draft.projectIds ?? []).includes(pr.id)"
                  class="h-auto w-full justify-start gap-2 rounded-none border-0 px-2 py-1.5 text-left text-sm font-normal hover:bg-row-hover focus-visible:focus-ring-inset motion-safe:active:translate-y-0 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                  @click="toggleProject(pr.id)"
                >
                  <Check class="size-3.5" :class="(draft.projectIds ?? []).includes(pr.id) ? 'opacity-100' : 'opacity-0'" />
                  <span class="min-w-0 flex-1 truncate">{{ pr.title }}</span>
                </Button>
                <p v-if="projectSearchError" role="alert" class="px-2 py-2 text-xs text-destructive">{{ projectSearchError }}</p>
                <p v-else-if="!projectMatches.length" class="px-2 py-2 text-xs text-muted-foreground">{{ t('ничего не найдено') }}</p>
              </div>
            </div>
          </div>
          <div class="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2">
            <span class="text-muted-foreground">{{ t('Исполнитель') }}</span>
            <Select
              :model-value="draft.unassigned ? 'none' : (draft.mine ? 'mine' : 'any')"
              @update:model-value="(v) => {
                const s = String(v ?? 'any');
                draft.mine = s === 'mine' || undefined;
                draft.unassigned = s === 'none' || undefined;
              }"
            >
              <SelectTrigger :aria-label="t('Исполнитель')" class="w-full min-w-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="any">{{ t('любой') }}</SelectItem>
                <SelectItem value="mine">{{ t('я') }}</SelectItem>
                <SelectItem value="none">{{ t('без исполнителя') }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <label class="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2">
            <span class="text-muted-foreground">{{ t('В названии') }}</span>
            <Input v-model="draft.search" :placeholder="t('слово в названии')" :aria-label="t('В названии')" class="w-full min-w-0" />
          </label>
          <p class="rounded-md bg-muted/50 px-2.5 py-1.5 text-xs text-muted-foreground"> {{ t('Будет сохранено:') }} {{ draftSummary }}
          </p>
          <p v-if="saveError" class="text-sm text-destructive" role="alert">{{ saveError }}</p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" @click="saveDialogOpen = false">{{ t('Отмена') }}</Button>
          <Button type="submit" :disabled="!saveName.trim()">{{ t('Сохранить') }}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>

  <CommandPalette
    v-if="currentUser"
    v-model:open="cmdOpen"
    :types="types"
    :accessible-specials="accessiblePaletteSpecials"
    @go-type="(k) => { void selectType(k).then((ok) => { if (ok) dropGlobalCard(); }); }"
    @go-special="(v) => selectSpecial(v)"
    @open-record="(id, typeKey) => openRecord(id, typeKey)"
    @open-wiki="openWikiPage"
    @open-event="openCalendarEvent"
    @report-bug="reportBugFromPalette"
  />

  <PasswordDialog v-if="currentUser" v-model:open="passwordOpen" />
  <MyProfileDialog
    v-if="currentUser && (profileOpen || holidayDialogOpen)" :key="currentUser.id"
    :initial-holiday="holidayDialogOpen" @profile="profileOpen = true; holidayDialogOpen = false"
    @close="profileOpen = false; holidayDialogOpen = false"
  />
  <WhatsNewDialog v-if="currentUser && whatsNew.open.value" @about="openAboutFromWhatsNew" @help="openHelpFromWhatsNew" />

  <HelpDrawer
    v-if="currentUser && helpDrawerMounted && special !== 'help'"
    v-model:open="helpOpen"
    :screen-key="currentScreenKey()"
    :initial-topic="helpTopic"
    :is-section-open="isHelpSectionOpen"
    :can-open-knowledge="canOpenKnowledge"
    :can-open-ai="sectionOpen('assistant')"
    @expand="expandHelpToFullScreen"
    @open-about="selectSpecial('about')"
    @open-knowledge="openKnowledge"
    @open-ai="toggleAiAsk"
    @report-bug="openBugReport()"
  />

  <!-- Багрепорт жучка: скриншот уже снят в openBugReport до открытия окна -->
  <BugReportDialog
    v-if="currentUser"
    v-model:open="bugDialogOpen"
    :initial-tab="bugDialogInitialTab"
    :screenshot="bugScreenshot"
    :diagnostics="bugDiagnostics"
  />

  <!-- Ссылка в ответе ассистента открывает карточку записи поверх панели:
       разговор продолжается делом, а не переписыванием номера в поиск. -->
  <AiAskPanel
    v-if="currentUser && special !== 'assistant'"
    v-model:open="aiAskOpen"
    :can-expand="sectionOpen('assistant')"
    @open-record="(id) => { aiAskOpen = false; openRecord(id, '', false, true); }"
    @open-wiki="(id, space) => { aiAskOpen = false; openWikiPage(id, space); }"
    @expand="openAssistantFull"
  />

  <GlobalConfirmDialog />
  <Toaster
    position="top-right"
    :offset="{ top: '58px', right: '16px' }"
    :mobile-offset="{ top: '58px', right: '12px', left: '12px' }"
  />
</template>

<style>
.app-brand-edge {
  background: var(--v5b-gradient);
  opacity: var(--v5b-edge-opacity);
}
html.hc .app-brand-edge {
  display: none;
}
</style>
