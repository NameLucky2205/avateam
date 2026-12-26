/**
 * @avateam/design-kit — Core tokens, 257-icon V5-B vector glass catalog, and V5-B logo assets.
 * Framework-agnostic: works in Vue, React, Svelte, Astro, Node, Figma, and plain HTML.
 */
import {
  GLASS_ICON_NAMES,
  V5B_VECTOR_ICONS,
  type GlassIconName,
  type VectorGlassLayers,
} from './icons-data.js';

export { GLASS_ICON_NAMES, V5B_VECTOR_ICONS, type GlassIconName, type VectorGlassLayers };
export {
  UI_KIT_MANIFEST,
  UI_KIT_VERSION,
  findUiKitComponent,
  type UiKitCategory,
  type UiKitComponentSpec,
  type UiKitManifest,
} from './manifest.js';
export type GlassIconTheme = 'light' | 'dark';
export type GlassIconVariant = 'glass' | 'mono';

export const V5B_SPECTRUM = {
  light: {
    start: '#5865f2',
    middle: '#0095c7',
    end: '#0ea366',
    gradient: 'linear-gradient(90deg, #5865f2 0%, #0095c7 48%, #0ea366 100%)',
  },
  dark: {
    start: '#8f98ff',
    middle: '#6be4ff',
    end: '#6dffb0',
    gradient: 'linear-gradient(90deg, #8f98ff 0%, #6be4ff 48%, #6dffb0 100%)',
  },
  badgeBackground: '#12142b',
} as const;

/** Semantic mapping of common ERP module/entity keys to G1 glass icon names. */
export const GLASS_ICON_BY_KEY: Readonly<Record<string, GlassIconName>> = {
  overview: 'overview',
  chronicle: 'history',
  reports: 'chart',
  analytics: 'chart',
  dev: 'git-branch',
  project: 'folder-kanban',
  'type:project': 'folder-kanban',
  work: 'tasks',
  task: 'tasks',
  'type:task': 'tasks',
  sales: 'sales',
  deal: 'sales',
  'type:deal': 'sales',
  lead: 'sales',
  'type:lead': 'sales',
  finance: 'wallet',
  docs: 'docs',
  documents: 'docs',
  contract: 'docs',
  'type:contract': 'docs',
  mail: 'mail',
  email: 'mail',
  calendar: 'calendar',
  meeting: 'calendar',
  'type:meeting': 'calendar',
  event: 'calendar',
  knowledge: 'wiki',
  wiki: 'wiki',
  assistant: 'ai',
  ai: 'ai',
  settings: 'settings',
  admin: 'shield',
  security: 'shield',
  about: 'info',
  support: 'life-buoy',
  ticket: 'inbox',
  'type:ticket': 'life-buoy',
  channels: 'inbox',
  inbox: 'inbox',
  contact: 'users',
  'type:contact': 'users',
  company: 'users',
  counterparty: 'users',
  'type:counterparty': 'users',
  trash: 'trash',
  archive: 'archive',
  bug: 'bug',
  comment: 'comment',
  mention: 'comment',
  bell: 'bell',
  notifications: 'bell',
  search: 'search',
  star: 'star',
  send: 'send',
  key: 'key',
  pin: 'pin',
  logout: 'logout',
  open: 'circle-dot',
  unassigned: 'user-x',
  'in-progress': 'progress',
  'my-debts': 'alarm',
  overdue: 'flame',
  won: 'trophy',
  lost: 'x-circle',
  queue: 'hand',
  filter: 'filter',
  plus: 'plus',
  add: 'plus',
  create: 'plus',
  refresh: 'refresh',
  reload: 'refresh',
  sync: 'refresh',
  edit: 'edit',
  pencil: 'edit',
  alert: 'alert',
  warning: 'alert',
  download: 'download',
  export: 'download',
  paperclip: 'paperclip',
  attachment: 'paperclip',
  chart: 'chart',
  funnel: 'chart',
  copy: 'copy',
  duplicate: 'copy',
  tag: 'tag',
  label: 'tag',
};

export function isGlassIconName(value: string): value is GlassIconName {
  return (GLASS_ICON_NAMES as readonly string[]).includes(value);
}

export function glassIconForKey(
  key: string | null | undefined,
  fallback: GlassIconName = 'overview',
): GlassIconName {
  if (!key) return fallback;
  if (Object.hasOwn(GLASS_ICON_BY_KEY, key)) return GLASS_ICON_BY_KEY[key]!;
  return isGlassIconName(key) ? key : fallback;
}

/**
 * Returns the static URL path for a standalone V5-B vector SVG icon when assets are hosted under `baseUrl`
 * (e.g. copied via `npx avateam-design-kit copy-assets ./public`).
 */
export function getGlassIconPath(
  name: GlassIconName,
  baseUrl = '/icons',
): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return `${cleanBase}/svg/${name}.svg`;
}

/**
 * Resolves the bundled standalone vector `.svg` asset URL via `import.meta.url` (also directly importable into Figma).
 */
export function getGlassIconAssetUrl(name: GlassIconName): string {
  return new URL(`../assets/icons/svg/${name}.svg`, import.meta.url).href;
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeSvgSize(value: number | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Renders the 3-layer V5-B optical glass vector inner `<svg>` markup (`defs` + `.v5b-gi-glass` + `.v5b-gi-stroke` + `.v5b-gi-accent`)
 * for a `viewBox="0 0 20 20"` canvas with an instance-scoped gradient ID.
 */
export function renderGlassIconInnerMarkup(
  name: GlassIconName,
  gradId: string,
): string {
  const safeName: GlassIconName = isGlassIconName(name) ? name : 'overview';
  const safeGradId = escapeXml(gradId);
  const entry = V5B_VECTOR_ICONS[safeName];
  const defs =
    `<defs><linearGradient id="${safeGradId}" gradientUnits="userSpaceOnUse" x1="2.5" y1="17.5" x2="17.5" y2="2.5">` +
    `<stop offset="0%" stop-color="var(--v5b-gi-c0, var(--v5b-c0, #5865f2))"/>` +
    `<stop offset="50%" stop-color="var(--v5b-gi-c1, var(--v5b-c1, #0095c7))"/>` +
    `<stop offset="100%" stop-color="var(--v5b-gi-c2, var(--v5b-c2, #0ea366))"/>` +
    `</linearGradient></defs>`;

  const glass = entry.glass.replace(/\/>/g, ` fill="url(#${safeGradId})" stroke="none"/>`);
  const stroke = entry.stroke.replace(/\/>/g, ' stroke="currentColor" stroke-width="1.5"/>');
  const accent = entry.accent.replace(/<([a-z]+)([^>]*)\/>/g, (_full, tag: string, attrs: string) => {
    if (attrs.includes('data-fill="1"')) {
      const clean = attrs.replace(' data-fill="1"', '');
      return `<${tag}${clean} fill="url(#${safeGradId})" stroke="none"/>`;
    }
    return `<${tag}${attrs} stroke="url(#${safeGradId})" stroke-width="1.5"/>`;
  });

  return (
    defs +
    `<g class="v5b-gi-glass">${glass}</g>` +
    `<g class="v5b-gi-stroke">${stroke}</g>` +
    `<g class="v5b-gi-accent">${accent}</g>`
  );
}

/** Builds a complete standalone `<svg viewBox="0 0 20 20">` string for any V5-B vector icon. */
export function buildGlassIconSvg(
  name: GlassIconName,
  options?: { size?: number; gradientId?: string; className?: string; variant?: GlassIconVariant },
): string {
  const safeName: GlassIconName = isGlassIconName(name) ? name : 'overview';
  const size = safeSvgSize(options?.size, 20);
  const gid = options?.gradientId ?? `v5bg-${safeName.replace(/-/g, '_')}`;
  const cls = escapeXml(options?.className ? `v5b-glass-icon ${options.className}` : 'v5b-glass-icon');
  const variantAttr = options?.variant === 'mono' ? ' data-icon-variant="mono"' : '';
  const inner = renderGlassIconInnerMarkup(safeName, gid);
  return `<svg xmlns="http://www.w3.org/2000/svg" class="${cls}" width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" data-icon-name="${safeName}"${variantAttr}>${inner}</svg>`;
}

/** V5-B "Split Peak + Orbit" geometric path (`viewBox="0 0 64 64"`). */
export const V5B_LOGO_PATH_D =
  'M27.07,10.79L11.91,42.19C13.51,42.16 14.84,42.31 16.72,42.11C18.59,41.90 21.88,41.20 23.18,40.95C24.48,40.70 24.06,40.73 24.50,40.62C24.79,40.10 24.22,41.45 25.37,39.08C26.53,36.71 30.41,31.12 31.42,26.41C32.43,21.70 31.42,16.03 31.42,10.83L27.07,10.79Z M32.62,10.79C32.61,16.00 31.81,22.20 32.58,26.41C33.35,30.62 35.70,32.84 37.26,36.06C39.19,35.07 41.51,33.97 43.06,33.08C44.61,32.19 45.41,31.50 46.58,30.72L36.97,10.83L32.62,10.79Z M48.86,19.08C47.01,19.12 44.72,19.46 42.64,19.66L43.43,21.52C44.99,21.56 46.88,21.51 48.11,21.64C49.35,21.78 50.22,22.10 50.85,22.31C51.47,22.51 51.53,22.60 51.84,22.89C52.15,23.17 52.42,23.63 52.71,24.01L52.63,26.08C52.16,26.82 51.85,27.56 51.22,28.31C50.59,29.07 49.73,29.85 48.86,30.59C47.98,31.33 47.30,31.89 45.96,32.75C44.62,33.60 43.10,34.61 40.82,35.73C38.54,36.85 35.15,38.39 32.29,39.46C29.43,40.52 26.44,41.44 23.67,42.11C20.91,42.77 17.74,43.21 15.72,43.43C13.71,43.65 12.70,43.51 11.58,43.43C10.46,43.35 9.70,43.16 9.01,42.93C8.32,42.71 7.83,42.40 7.44,42.11C7.04,41.81 6.91,41.47 6.65,41.15L6.49,39.66C6.71,39.11 6.83,38.56 7.15,38.01C7.47,37.45 7.82,36.96 8.39,36.35C8.96,35.73 9.34,35.24 10.59,34.32C11.84,33.40 14.12,32.00 15.89,30.84L17.05,28.36C14.98,29.63 12.66,30.82 10.83,32.17C9.00,33.51 7.18,35.18 6.07,36.43C4.96,37.68 4.51,38.78 4.17,39.66C3.82,40.55 3.97,41.22 4.00,41.73C4.03,42.24 3.92,42.22 4.33,42.73C4.74,43.23 5.50,44.23 6.44,44.76C7.39,45.29 8.93,45.67 10.01,45.92C11.08,46.17 11.18,46.25 12.91,46.25C14.63,46.25 18.15,46.14 20.36,45.92C22.57,45.70 24.09,45.38 26.16,44.92C28.23,44.47 30.50,43.90 32.79,43.18C35.08,42.47 37.62,41.55 39.91,40.62C42.20,39.68 44.55,38.59 46.54,37.55C48.53,36.51 50.28,35.45 51.84,34.40C53.40,33.35 54.71,32.38 55.90,31.25C57.09,30.13 58.32,28.68 59.01,27.65C59.69,26.62 59.83,25.70 60.00,25.08C60.17,24.46 60.08,24.35 60.00,23.92C59.92,23.50 59.90,23.05 59.50,22.51C59.11,21.98 58.60,21.25 57.64,20.73C56.68,20.22 55.21,19.68 53.75,19.41C52.28,19.13 50.71,19.04 48.86,19.08Z M49.60,37.22C47.73,38.21 45.58,39.42 43.97,40.20C42.36,40.98 41.29,41.33 39.95,41.90C41.50,45.16 43.69,49.79 44.59,51.67C45.50,53.56 45.12,52.70 45.38,53.21L57.39,53.21L49.60,37.22Z M21.27,46.99C19.70,47.16 18.51,47.48 16.55,47.49C14.59,47.50 11.86,47.21 9.51,47.08L6.57,53.17L18.62,53.21L21.56,47.12L21.27,46.99Z';

export function buildV5bLogoSvg(
  theme: GlassIconTheme = 'light',
  options?: { size?: number; title?: string; gradientId?: string },
): string {
  const palette = Object.hasOwn(V5B_SPECTRUM, theme) ? V5B_SPECTRUM[theme] : V5B_SPECTRUM.light;
  const size = safeSvgSize(options?.size, 64);
  const title = escapeXml(options?.title ?? 'Team ERP');
  const gid = escapeXml(options?.gradientId ?? `v5b-logo-${theme}`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64" fill="none"><title>${title}</title><defs><linearGradient id="${gid}" x1="12" y1="12" x2="54" y2="52" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="${palette.start}"/><stop offset="48%" stop-color="${palette.middle}"/><stop offset="100%" stop-color="${palette.end}"/></linearGradient></defs><path fill="url(#${gid})" fill-rule="evenodd" d="${V5B_LOGO_PATH_D}"/></svg>`;
}
