/**
 * Machine-readable component registry for Team ERP UI-Kit v2.4.0 (V5-B).
 *
 * Used by AI agents, the CLI (`npx avateam-design-kit components|manifest`),
 * the `#view=ui-kit` showcase, and CI guard `apps/web/src/ui-kit-guard.test.ts`
 * to enforce the UI-Kit-First rule: extend the UI-Kit before adding screen-level UI.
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
  /** Directory name under `apps/web/src/components/ui/` (null for packages outside ui/). */
  readonly uiDir: string | null;
  readonly importPath: string;
  readonly exports: readonly string[];
  readonly summary: string;
  readonly variants?: readonly string[];
  readonly sizes?: readonly string[];
  readonly tones?: readonly string[];
  readonly modes?: readonly string[];
  readonly a11y: string;
  readonly since: '2.0.0' | '2.2.0' | '2.3.0' | '2.4.0';
  readonly avoid?: string;
}

export interface UiKitManifest {
  readonly version: '2.4.0';
  readonly spectrum: 'V5-B';
  readonly themes: readonly ['light', 'dark', 'hc'];
  readonly densities: readonly ['comfortable', 'compact'];
  readonly states: readonly ['default', 'hover', 'pressed', 'focus', 'selected', 'disabled'];
  readonly showcaseRoute: '#view=ui-kit';
  readonly iconCount: 257;
  readonly components: readonly UiKitComponentSpec[];
}

export const UI_KIT_VERSION = '2.4.0' as const;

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
      summary: 'Unified UI-Kit button supporting 6 interaction states, 3 themes, and 2 densities.',
      variants: ['default', 'destructive', 'destructive-soft', 'outline', 'secondary', 'ghost', 'link'],
      sizes: ['default', 'sm', 'xs', 'lg', 'icon', 'icon-sm', 'icon-xs'],
      a11y: 'Explicit type="button"|"submit", :aria-label for icon-only buttons, :selected / :aria-pressed for toggles, focus-visible:focus-ring(-inset).',
      since: '2.2.0',
      avoid: 'Raw <button class="..."> elements and ad-hoc CSS classes such as .card-act or .bulk-act.',
    },
    {
      id: 'button-group',
      name: 'ButtonGroup',
      category: 'action',
      uiDir: 'button-group',
      importPath: '@/components/ui/button-group',
      exports: ['ButtonGroup'],
      summary: 'Connected button group or split button (action + menu) with shared borders and unclipped focus rings.',
      modes: ['horizontal', 'vertical'],
      a11y: 'role="group" with aria-label; focused child button elevates to z-10.',
      since: '2.3.0',
      avoid: 'Manually stitching buttons with -ml-px and rounded-none across screens.',
    },
    {
      id: 'segmented-control',
      name: 'SegmentedControl',
      category: 'action',
      uiDir: 'segmented-control',
      importPath: '@/components/ui/segmented-control',
      exports: ['SegmentedControl'],
      summary: 'Unified segmented switcher for modes, views, and date ranges (radio / tab / toggle) with keyboard navigation.',
      sizes: ['xs', 'sm', 'default'],
      modes: ['radio', 'tab', 'toggle'],
      a11y: 'role="radiogroup"|"tablist"|"group", Left/Right/Home/End arrow navigation, aria-checked/aria-selected/aria-pressed.',
      since: '2.3.0',
      avoid: 'Custom div tracks with raw <button> groups for mode switching.',
    },
    {
      id: 'toolbar',
      name: 'Toolbar',
      category: 'action',
      uiDir: 'toolbar',
      importPath: '@/components/ui/toolbar',
      exports: ['Toolbar', 'ToolbarGroup', 'ToolbarSeparator', 'toolbarVariants'],
      summary: 'Action and filter bar (default), bulk row-selection bar (selection), and lightweight header toolbar (plain).',
      variants: ['default', 'selection', 'plain'],
      a11y: 'role="toolbar" with aria-label and vertical role="separator" dividers.',
      since: '2.3.0',
      avoid: 'Ad-hoc filter strips and bulk-action bars with inconsistent spacing and backgrounds.',
    },

    // ── Feedback & Status ──
    {
      id: 'banner',
      name: 'Banner',
      category: 'feedback',
      uiDir: 'banner',
      importPath: '@/components/ui/banner',
      exports: ['Banner', 'bannerVariants'],
      summary: 'Inline status, warning, or error banner built on WCAG AA/AAA --tone-* tokens with an actions slot.',
      tones: ['neutral', 'info', 'success', 'warning', 'danger'],
      a11y: 'role="alert" for danger/warning and role="status" for info/success/neutral; dismiss button uses DS Button.',
      since: '2.3.0',
      avoid: 'Custom div bg-destructive/10 text-destructive banners (fail contrast in Light and High Contrast themes).',
    },
    {
      id: 'badge',
      name: 'Badge',
      category: 'feedback',
      uiDir: 'badge',
      importPath: '@/components/ui/badge',
      exports: ['Badge', 'badgeVariants'],
      summary: 'Compact status, counter, or category pill.',
      variants: [
        'default', 'secondary', 'destructive', 'outline',
        'soft-danger', 'soft-warning', 'soft-success', 'soft-info', 'soft-amber', 'soft-neutral', 'plain',
      ],
      a11y: 'Non-interactive <span> label; use <Button :selected> for clickable filter chips.',
      since: '2.0.0',
    },
    {
      id: 'progress',
      name: 'Progress',
      category: 'feedback',
      uiDir: 'progress',
      importPath: '@/components/ui/progress',
      exports: ['Progress'],
      summary: 'Progress bar for task completion or goal attainment.',
      a11y: 'Reka UI ProgressRoot with aria-valuenow and aria-valuemax.',
      since: '2.0.0',
    },
    {
      id: 'sonner',
      name: 'Toaster / toast',
      category: 'feedback',
      uiDir: 'sonner',
      importPath: '@/components/ui/sonner',
      exports: ['Toaster', 'toast'],
      summary: 'Floating toast notifications (--z-toast: 100) styled with --tone-* tokens.',
      a11y: 'Live notification region with optional action/undo button support.',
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
      summary: 'Single-line text input with focus-ring-field and aria-invalid states.',
      a11y: 'Paired with a <Label> or explicit aria-label.',
      since: '2.0.0',
    },
    {
      id: 'textarea',
      name: 'Textarea',
      category: 'form',
      uiDir: 'textarea',
      importPath: '@/components/ui/textarea',
      exports: ['Textarea'],
      summary: 'Multi-line text input field.',
      a11y: 'Paired with a <Label> or explicit aria-label.',
      since: '2.0.0',
    },
    {
      id: 'label',
      name: 'Label',
      category: 'form',
      uiDir: 'label',
      importPath: '@/components/ui/label',
      exports: ['Label'],
      summary: 'Accessible form field label.',
      a11y: 'Reka UI Label linked via for/id attributes.',
      since: '2.0.0',
    },
    {
      id: 'checkbox',
      name: 'Checkbox',
      category: 'form',
      uiDir: 'checkbox',
      importPath: '@/components/ui/checkbox',
      exports: ['Checkbox'],
      summary: 'Selection checkbox supporting checked, unchecked, and indeterminate states.',
      a11y: 'Reka UI Checkbox with aria-label and focus-visible:focus-ring.',
      since: '2.0.0',
    },
    {
      id: 'switch',
      name: 'Switch',
      category: 'form',
      uiDir: 'switch',
      importPath: '@/components/ui/switch',
      exports: ['Switch'],
      summary: 'Accessible binary on/off toggle switch with >= 24px touch target and >= 3:1 WCAG 1.4.11 contrast across Light, Dark, and High Contrast.',
      sizes: ['sm', 'default'],
      a11y: 'Reka UI Switch with role="switch", aria-checked, Space/Enter toggle, and focus-visible:focus-ring; paired with <Label> or aria-label.',
      since: '2.4.0',
      avoid: 'Ad-hoc <Button role="switch"> or custom MailToggle implementations.',
    },
    {
      id: 'select',
      name: 'Select',
      category: 'form',
      uiDir: 'select',
      importPath: '@/components/ui/select',
      exports: ['Select', 'SelectTrigger', 'SelectValue', 'SelectContent', 'SelectItem', 'SelectGroup', 'SelectLabel'],
      summary: 'Dropdown option selector.',
      a11y: 'Reka UI Select with keyboard navigation and aria-label on SelectTrigger.',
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
      summary: 'Card surface using --surface-card elevation and --radius-surface-card corner radius.',
      a11y: 'Semantic heading and content container structure.',
      since: '2.0.0',
    },
    {
      id: 'separator',
      name: 'Separator',
      category: 'layout',
      uiDir: 'separator',
      importPath: '@/components/ui/separator',
      exports: ['Separator'],
      summary: 'Horizontal or vertical section divider.',
      a11y: 'Reka UI Separator (decorative by default).',
      since: '2.0.0',
    },
    {
      id: 'table',
      name: 'Table',
      category: 'data',
      uiDir: 'table',
      importPath: '@/components/ui/table',
      exports: ['Table', 'TableHeader', 'TableBody', 'TableRow', 'TableHead', 'TableCell', 'TableEmpty'],
      summary: 'Data table container with Comfortable/Compact density and sticky headers.',
      a11y: 'Native HTML table markup with semantic <th> headers.',
      since: '2.0.0',
    },
    {
      id: 'avatar',
      name: 'Avatar',
      category: 'data',
      uiDir: 'avatar',
      importPath: '@/components/ui/avatar',
      exports: ['Avatar', 'AvatarImage', 'AvatarFallback'],
      summary: 'User or contact avatar with initials fallback.',
      a11y: 'Alt text on AvatarImage; initials displayed in AvatarFallback.',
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
      summary: 'Tabbed navigation bar paired with content panels.',
      a11y: 'Reka UI Tabs with role="tablist"/"tab"/"tabpanel" and keyboard focus management.',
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
      summary: 'Modal dialog with V5-B BrandEdge accent bar on the --z-modal layer.',
      a11y: 'Focus trap, Escape key dismissal, DialogTitle + DialogDescription.',
      since: '2.2.0',
    },
    {
      id: 'sheet',
      name: 'Sheet',
      category: 'overlay',
      uiDir: 'sheet',
      importPath: '@/components/ui/sheet',
      exports: ['Sheet', 'SheetContent', 'SheetHeader', 'SheetTitle', 'SheetClose'],
      summary: 'Side or bottom slide-over drawer on the --z-drawer layer.',
      a11y: 'Focus trap, Escape key dismissal, SheetTitle + hidden DialogDescription via the description prop.',
      since: '2.0.0',
    },
    {
      id: 'dropdown-menu',
      name: 'DropdownMenu',
      category: 'overlay',
      uiDir: 'dropdown-menu',
      importPath: '@/components/ui/dropdown-menu',
      exports: ['DropdownMenu', 'DropdownMenuTrigger', 'DropdownMenuContent', 'DropdownMenuItem', 'DropdownMenuLabel', 'DropdownMenuSeparator'],
      summary: 'Contextual action dropdown menu (--z-popover).',
      a11y: 'Reka UI DropdownMenu; trigger wraps <Button> via as-child.',
      since: '2.0.0',
    },
    {
      id: 'popover',
      name: 'Popover',
      category: 'overlay',
      uiDir: 'popover',
      importPath: '@/components/ui/popover',
      exports: ['Popover', 'PopoverTrigger', 'PopoverContent', 'PopoverAnchor'],
      summary: 'Anchored popover panel for inline forms or filters (--z-popover).',
      a11y: 'Reka UI Popover; trigger wraps <Button> via as-child.',
      since: '2.0.0',
    },
    {
      id: 'tooltip',
      name: 'Tooltip',
      category: 'overlay',
      uiDir: 'tooltip',
      importPath: '@/components/ui/tooltip',
      exports: ['Tooltip', 'TooltipProvider', 'TooltipTrigger', 'TooltipContent'],
      summary: 'Hover/focus tooltip on the --z-tooltip layer.',
      a11y: 'Reka UI Tooltip; icon-only buttons must also provide aria-label.',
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
      summary: '257 three-layer optical vector icons in V5-B (glass / mono) from @avateam/design-kit.',
      variants: ['glass', 'mono'],
      a11y: 'aria-hidden="true" by default; visible label or aria-label is provided on the parent.',
      since: '2.2.0',
      avoid: 'Inline ad-hoc <svg> icons or raw emoji instead of system icons.',
    },
  ],
};

export function findUiKitComponent(id: string): UiKitComponentSpec | undefined {
  return UI_KIT_MANIFEST.components.find((c) => c.id === id);
}
