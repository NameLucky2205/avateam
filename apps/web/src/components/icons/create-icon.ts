/**
 * Единый адаптер иконок поверх `@avateam/design-kit` (V5-B 3-layer SVG, 20×20 master).
 *
 * Все 237 именованных значков рендерятся напрямую через `renderGlassIconInnerMarkup`
 * без `onMounted(() => getBoundingClientRect())` layout reflow.
 *
 * Пропсы совместимы с lucide-vue-next: `size`, `strokeWidth`, `absoluteStrokeWidth`,
 * `color`, `variant` (`'glass' | 'duo' | 'mono'`); `class`/`style`/`aria-*` проходят
 * на `<svg>` как обычные атрибуты.
 */
import { defineComponent, h, normalizeClass, useId, type FunctionalComponent, type PropType } from 'vue';
import {
  isGlassIconName,
  renderGlassIconInnerMarkup,
  type GlassIconName,
} from '@avateam/design-kit';

/** Нарисованные размеры, по возрастанию (сохранены для совместимости API и утилит). */
export const ICON_SIZES = [16, 20, 24] as const;
export type IconSize = (typeof ICON_SIZES)[number];
export type IconVariant = 'duo' | 'glass' | 'mono';

/** Устаревший кортеж разметки (сохранён как тип для обратной совместимости). */
export type IconData = readonly [string, string, string, string, string, string];

/** Ближайший нарисованный размер; при равенстве — меньший (чётче на экране). */
export function nearestSize(px: number): IconSize {
  let best: IconSize = ICON_SIZES[0];
  for (const s of ICON_SIZES) if (Math.abs(s - px) < Math.abs(best - px)) best = s;
  return best;
}

/** Размер из классов Tailwind (size-4, w-5, h-[18px]) или null. */
export function sizeFromClass(cls: string): number | null {
  const m = /(?:^|\s)(?:size|w|h)-(?:(\d+(?:\.\d+)?)|\[(\d+(?:\.\d+)?)px\])(?=\s|$)/.exec(cls);
  if (!m) return null;
  return m[1] !== undefined ? Number(m[1]) * 4 : Number(m[2]);
}

function scaleStroke(markup: string, factor: number): string {
  if (factor === 1) return markup;
  return markup.replace(
    /stroke-width="([\d.]+)"/g,
    (_, w: string) => `stroke-width="${+(Number(w) * factor).toFixed(3)}"`,
  );
}

export function createIcon(name: GlassIconName | (string & {}), _legacyData?: IconData) {
  const safeName: GlassIconName = isGlassIconName(name) ? name : 'overview';
  const componentName = name.replace(/(^|-)(\w)/g, (_, __, c: string) => c.toUpperCase());

  return defineComponent({
    name: componentName,
    props: {
      size: { type: [Number, String] as PropType<number | string>, default: undefined },
      strokeWidth: { type: [Number, String] as PropType<number | string>, default: undefined },
      absoluteStrokeWidth: { type: Boolean, default: false },
      color: { type: String, default: undefined },
      variant: { type: String as PropType<IconVariant>, default: 'glass' },
    },
    setup(props, { attrs }) {
      const gradId = `dsg-${useId()}`;

      return () => {
        const sizeProp = props.size === undefined ? null : Number(props.size);
        const classSize = sizeFromClass(normalizeClass(attrs.class));
        const px = sizeProp ?? classSize ?? 20;
        const outer = sizeProp ?? classSize ?? 24;

        let factor = 1;
        if (props.strokeWidth !== undefined) {
          factor = Number(props.strokeWidth) / 2; // 2 — умолчание lucide, 1.5 — master stroke V5-B
          if (props.absoluteStrokeWidth && px > 0) factor *= 20 / px;
        }

        const isMono = props.variant === 'mono';
        const innerHTML = scaleStroke(renderGlassIconInnerMarkup(safeName, gradId), factor);

        let style: Record<string, string> | undefined;
        if (props.color) {
          const accent = props.color;
          style = {
            ...(accent !== 'currentColor' ? { color: accent } : {}),
            '--v5b-gi-c0': accent,
            '--v5b-gi-c1': accent,
            '--v5b-gi-c2': accent,
            '--color-icon-accent': accent,
            '--icon-grad-0': accent,
            '--icon-grad-1': accent,
            '--icon-grad-2': accent,
          };
        }

        return h('svg', {
          xmlns: 'http://www.w3.org/2000/svg',
          width: outer,
          height: outer,
          viewBox: '0 0 20 20',
          fill: 'none',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          'aria-hidden': attrs['aria-label'] || attrs['aria-labelledby'] || attrs.role ? undefined : 'true',
          'data-icon-name': safeName,
          'data-icon-variant': isMono ? 'mono' : undefined,
          class: ['v5b-glass-icon', 'ds-icon', `ds-icon-${name}`],
          style,
          innerHTML,
        });
      };
    },
  });
}

/** Тип компонента значка (замена LucideIcon). */
export type DsIcon = ReturnType<typeof createIcon>;
/** Для совместимости с прежними аннотациями `LucideIcon`. */
export type LucideIcon = DsIcon | FunctionalComponent;
