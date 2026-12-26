/**
 * Машиночитаемый реестр компонентов Team ERP UI-Kit v2.3.0 (V5-B).
 *
 * Используется ИИ-агентами, CLI (`npx avateam-design-kit components|manifest`),
 * витриной `#view=ui-kit` и CI-проверкой `apps/web/src/ui-kit-guard.test.ts`
 * для соблюдения правила UI-Kit-First: сначала расширение UI-Kit, потом экран.
 */

export type UiKitCategory =
  | 'action'
  | 'navigation'
  | 'feedback'
  | 'form'
  | 'layout'
  | 'overlay'
  | 'data'
  | 'icons';

export interface UiKitComponentSpec {
  readonly id: string;
  readonly name: string;
  readonly category: UiKitCategory;
  /** Имя каталога в `apps/web/src/components/ui/` (null для пакетов вне ui/). */
  readonly uiDir: string | null;
  readonly importPath: string;
  readonly exports: readonly string[];
  readonly summary: string;
  readonly variants?: readonly string[];
  readonly sizes?: readonly string[];
  readonly tones?: readonly string[];
  readonly modes?: readonly string[];
  readonly a11y: string;
  readonly since: '2.0.0' | '2.2.0' | '2.3.0';
  readonly avoid?: string;
}

export interface UiKitManifest {
  readonly version: '2.3.0';
  readonly spectrum: 'V5-B';
  readonly themes: readonly ['light', 'dark', 'hc'];
  readonly densities: readonly ['comfortable', 'compact'];
  readonly states: readonly ['default', 'hover', 'pressed', 'focus', 'selected', 'disabled'];
  readonly showcaseRoute: '#view=ui-kit';
  readonly iconCount: 257;
  readonly components: readonly UiKitComponentSpec[];
}

export const UI_KIT_VERSION = '2.3.0' as const;

export const UI_KIT_MANIFEST: UiKitManifest = {
  version: UI_KIT_VERSION,
  spectrum: 'V5-B',
  themes: ['light', 'dark', 'hc'],
  densities: ['comfortable', 'compact'],
  states: ['default', 'hover', 'pressed', 'focus', 'selected', 'disabled'],
  showcaseRoute: '#view=ui-kit',
  iconCount: 257,
  components: [
    // ── Action ──
    {
      id: 'button',
      name: 'Button',
      category: 'action',
      uiDir: 'button',
      importPath: '@/components/ui/button',
      exports: ['Button', 'buttonVariants'],
      summary: 'Единая кнопка UI-Kit с 6 состояниями, 3 темами и 2 плотностями.',
      variants: ['default', 'destructive', 'destructive-soft', 'outline', 'secondary', 'ghost', 'link'],
      sizes: ['default', 'sm', 'xs', 'lg', 'icon', 'icon-sm', 'icon-xs'],
      a11y: 'Явный type="button"|"submit", :aria-label для иконок, :selected / :aria-pressed для переключателей, focus-visible:focus-ring(-inset).',
      since: '2.2.0',
      avoid: 'Сырые <button class="..."> и локальные CSS-классы вроде .card-act / .bulk-act.',
    },
    {
      id: 'button-group',
      name: 'ButtonGroup',
      category: 'action',
      uiDir: 'button-group',
      importPath: '@/components/ui/button-group',
      exports: ['ButtonGroup'],
      summary: 'Связанная группа кнопок или split-кнопка (действие + меню) с общими границами и без обрезки фокуса.',
      modes: ['horizontal', 'vertical'],
      a11y: 'role="group" с aria-label; дочерняя кнопка в фокусе поднимается на z-10.',
      since: '2.3.0',
      avoid: 'Ручное склеивание кнопок через -ml-px и rounded-none по экранам.',
    },
    {
      id: 'segmented-control',
      name: 'SegmentedControl',
      category: 'action',
      uiDir: 'segmented-control',
      importPath: '@/components/ui/segmented-control',
      exports: ['SegmentedControl'],
      summary: 'Единый сегментированный переключатель режимов, видов и периодов (radio / tab / toggle) с клавиатурной навигацией.',
      sizes: ['xs', 'sm', 'default'],
      modes: ['radio', 'tab', 'toggle'],
      a11y: 'role="radiogroup"|"tablist"|"group", стрелки Left/Right/Home/End для переключения, aria-checked/aria-selected/aria-pressed.',
      since: '2.3.0',
      avoid: 'Локальные div-треки с набором <button> для переключения режимов.',
    },
    {
      id: 'toolbar',
      name: 'Toolbar',
      category: 'action',
      uiDir: 'toolbar',
      importPath: '@/components/ui/toolbar',
      exports: ['Toolbar', 'ToolbarGroup', 'ToolbarSeparator', 'toolbarVariants'],
      summary: 'Панель действий и фильтров (default), панель массового выбора строк (selection) и лёгкий заголовочный тулбар (plain).',
      variants: ['default', 'selection', 'plain'],
      a11y: 'role="toolbar" с aria-label и вертикальными разделителями role="separator".',
      since: '2.3.0',
      avoid: 'Разрозненные полосы фильтров и массовых действий с произвольными отступами и фоном.',
    },

    // ── Feedback & Status ──
    {
      id: 'banner',
      name: 'Banner',
      category: 'feedback',
      uiDir: 'banner',
      importPath: '@/components/ui/banner',
      exports: ['Banner', 'bannerVariants'],
      summary: 'Встроенная плашка состояния, предупреждения или ошибки с контрастными токенами --tone-* (WCAG AA/AAA) и слотом действий.',
      tones: ['neutral', 'info', 'success', 'warning', 'danger'],
      a11y: 'role="alert" для danger/warning и role="status" для info/success/neutral; кнопка закрытия через DS Button.',
      since: '2.3.0',
      avoid: 'Самодельные div bg-destructive/10 text-destructive (не проходят контраст в светлой и HC-теме).',
    },
    {
      id: 'badge',
      name: 'Badge',
      category: 'feedback',
      uiDir: 'badge',
      importPath: '@/components/ui/badge',
      exports: ['Badge', 'badgeVariants'],
      summary: 'Компактная метка статуса, счётчика или категории.',
      variants: [
        'default', 'secondary', 'destructive', 'outline',
        'soft-danger', 'soft-warning', 'soft-success', 'soft-info', 'soft-amber', 'soft-neutral', 'plain',
      ],
      a11y: 'Неинтерактивная метка <span>; для кликабельных фильтров-чипов используйте <Button :selected>.',
      since: '2.0.0',
    },
    {
      id: 'progress',
      name: 'Progress',
      category: 'feedback',
      uiDir: 'progress',
      importPath: '@/components/ui/progress',
      exports: ['Progress'],
      summary: 'Индикатор прогресса выполнения операции или плана.',
      a11y: 'Reka UI ProgressRoot с aria-valuenow/aria-valuemax.',
      since: '2.0.0',
    },
    {
      id: 'sonner',
      name: 'Toaster / toast',
      category: 'feedback',
      uiDir: 'sonner',
      importPath: '@/components/ui/sonner',
      exports: ['Toaster', 'toast'],
      summary: 'Всплывающие уведомления поверх интерфейса (--z-toast: 100) на токенах --tone-*.',
      a11y: 'Live-регион уведомлений с поддержкой кнопки действия/отмены.',
      since: '2.2.0',
    },

    // ── Form Controls ──
    {
      id: 'input',
      name: 'Input',
      category: 'form',
      uiDir: 'input',
      importPath: '@/components/ui/input',
      exports: ['Input'],
      summary: 'Однострочное текстовое поле ввода с состояниями focus-ring-field и aria-invalid.',
      a11y: 'Привязывается к <Label> или aria-label.',
      since: '2.0.0',
    },
    {
      id: 'textarea',
      name: 'Textarea',
      category: 'form',
      uiDir: 'textarea',
      importPath: '@/components/ui/textarea',
      exports: ['Textarea'],
      summary: 'Многострочное текстовое поле ввода.',
      a11y: 'Привязывается к <Label> или aria-label.',
      since: '2.0.0',
    },
    {
      id: 'label',
      name: 'Label',
      category: 'form',
      uiDir: 'label',
      importPath: '@/components/ui/label',
      exports: ['Label'],
      summary: 'Доступная подпись поля формы.',
      a11y: 'Reka UI Label с привязкой for/id.',
      since: '2.0.0',
    },
    {
      id: 'checkbox',
      name: 'Checkbox',
      category: 'form',
      uiDir: 'checkbox',
      importPath: '@/components/ui/checkbox',
      exports: ['Checkbox'],
      summary: 'Флажок выбора (включая смешанное состояние indeterminate).',
      a11y: 'Reka UI Checkbox с aria-label и focus-visible:focus-ring.',
      since: '2.0.0',
    },
    {
      id: 'select',
      name: 'Select',
      category: 'form',
      uiDir: 'select',
      importPath: '@/components/ui/select',
      exports: ['Select', 'SelectTrigger', 'SelectValue', 'SelectContent', 'SelectItem', 'SelectGroup', 'SelectLabel'],
      summary: 'Выпадающий список выбора значения.',
      a11y: 'Reka UI Select с клавиатурной навигацией и aria-label на SelectTrigger.',
      since: '2.0.0',
    },

    // ── Layout & Data ──
    {
      id: 'card',
      name: 'Card',
      category: 'layout',
      uiDir: 'card',
      importPath: '@/components/ui/card',
      exports: ['Card', 'CardHeader', 'CardTitle', 'CardDescription', 'CardContent'],
      summary: 'Поверхность-карточка уровня --surface-card со скруглением --radius-surface-card.',
      a11y: 'Семантическая структура заголовка и содержимого.',
      since: '2.0.0',
    },
    {
      id: 'separator',
      name: 'Separator',
      category: 'layout',
      uiDir: 'separator',
      importPath: '@/components/ui/separator',
      exports: ['Separator'],
      summary: 'Горизонтальный или вертикальный разделитель блоков.',
      a11y: 'Reka UI Separator (decorative по умолчанию).',
      since: '2.0.0',
    },
    {
      id: 'table',
      name: 'Table',
      category: 'data',
      uiDir: 'table',
      importPath: '@/components/ui/table',
      exports: ['Table', 'TableHeader', 'TableBody', 'TableRow', 'TableHead', 'TableCell', 'TableEmpty'],
      summary: 'Табличный контейнер с поддержкой плотностей Comfortable/Compact и липкой шапки.',
      a11y: 'Нативная HTML-таблица с заголовками <th>.',
      since: '2.0.0',
    },
    {
      id: 'avatar',
      name: 'Avatar',
      category: 'data',
      uiDir: 'avatar',
      importPath: '@/components/ui/avatar',
      exports: ['Avatar', 'AvatarImage', 'AvatarFallback'],
      summary: 'Аватар сотрудника или контакта с резервными инициалами.',
      a11y: 'Alt-текст на AvatarImage, инициалы в AvatarFallback.',
      since: '2.0.0',
    },

    // ── Navigation ──
    {
      id: 'tabs',
      name: 'Tabs',
      category: 'navigation',
      uiDir: 'tabs',
      importPath: '@/components/ui/tabs',
      exports: ['Tabs', 'TabsList', 'TabsTrigger', 'TabsContent'],
      summary: 'Вкладки с панелями содержимого.',
      a11y: 'Reka UI Tabs (role="tablist"/"tab"/"tabpanel" и клавиатурный фокус).',
      since: '2.0.0',
    },

    // ── Overlay ──
    {
      id: 'dialog',
      name: 'Dialog',
      category: 'overlay',
      uiDir: 'dialog',
      importPath: '@/components/ui/dialog',
      exports: ['Dialog', 'DialogContent', 'DialogHeader', 'DialogTitle', 'DialogDescription', 'DialogFooter', 'DialogTrigger', 'DialogClose'],
      summary: 'Модальное окно с фирменной V5-B линией BrandEdge и слоем --z-modal.',
      a11y: 'Focus trap, Escape, DialogTitle + DialogDescription.',
      since: '2.2.0',
    },
    {
      id: 'sheet',
      name: 'Sheet',
      category: 'overlay',
      uiDir: 'sheet',
      importPath: '@/components/ui/sheet',
      exports: ['Sheet', 'SheetContent', 'SheetHeader', 'SheetTitle', 'SheetClose'],
      summary: 'Боковая или нижняя выдвижная панель (Drawer) на слое --z-drawer.',
      a11y: 'Focus trap, Escape, SheetTitle + SheetDescription.',
      since: '2.0.0',
    },
    {
      id: 'dropdown-menu',
      name: 'DropdownMenu',
      category: 'overlay',
      uiDir: 'dropdown-menu',
      importPath: '@/components/ui/dropdown-menu',
      exports: ['DropdownMenu', 'DropdownMenuTrigger', 'DropdownMenuContent', 'DropdownMenuItem', 'DropdownMenuLabel', 'DropdownMenuSeparator'],
      summary: 'Выпадающее меню действий (--z-popover).',
      a11y: 'Reka UI DropdownMenu; триггер через as-child оборачивает <Button>.',
      since: '2.0.0',
    },
    {
      id: 'popover',
      name: 'Popover',
      category: 'overlay',
      uiDir: 'popover',
      importPath: '@/components/ui/popover',
      exports: ['Popover', 'PopoverTrigger', 'PopoverContent', 'PopoverAnchor'],
      summary: 'Всплывающая карточка с формой или фильтром (--z-popover).',
      a11y: 'Reka UI Popover; триггер через as-child оборачивает <Button>.',
      since: '2.0.0',
    },
    {
      id: 'tooltip',
      name: 'Tooltip',
      category: 'overlay',
      uiDir: 'tooltip',
      importPath: '@/components/ui/tooltip',
      exports: ['Tooltip', 'TooltipProvider', 'TooltipTrigger', 'TooltipContent'],
      summary: 'Всплывающая подсказка на слое --z-tooltip.',
      a11y: 'Reka UI Tooltip; кнопки-иконки дополнительно имеют aria-label.',
      since: '2.0.0',
    },

    // ── Icons ──
    {
      id: 'glass-icon',
      name: 'GlassIcon',
      category: 'icons',
      uiDir: null,
      importPath: '@/components/icons',
      exports: ['GlassIcon'],
      summary: '257 трёхслойных оптических векторных иконок V5-B (glass / mono) из @avateam/design-kit.',
      variants: ['glass', 'mono'],
      a11y: 'aria-hidden="true" по умолчанию; текстовая подпись или aria-label задаётся на родителе.',
      since: '2.2.0',
      avoid: 'Встроенные самодельные <svg> или эмодзи вместо системных иконок.',
    },
  ],
};

export function findUiKitComponent(id: string): UiKitComponentSpec | undefined {
  return UI_KIT_MANIFEST.components.find((c) => c.id === id);
}
