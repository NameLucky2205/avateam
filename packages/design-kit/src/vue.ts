/**
 * @avateam/design-kit/vue — Ready-to-use Vue 3 components (compiled ESM, no SFC compiler needed).
 */
import { defineComponent, h, useId, type App, type PropType } from 'vue';
import {
  isGlassIconName,
  renderGlassIconInnerMarkup,
  V5B_LOGO_PATH_D,
  type GlassIconName,
  type GlassIconVariant,
} from './index.js';

export const GlassIcon = defineComponent({
  name: 'V5bGlassIcon',
  props: {
    name: {
      type: String as PropType<GlassIconName>,
      required: true,
    },
    size: {
      type: Number,
      default: 20,
    },
    /**
     * Force `'light'` or `'dark'`, or `'auto'` (default) to follow `html.dark` via CSS tokens.
     */
    theme: {
      type: String as PropType<'auto' | 'light' | 'dark'>,
      default: 'auto',
    },
    /**
     * `'glass'` (default) renders the 3-layer V5-B optical icon; `'mono'` renders crisp currentColor without glass sheen.
     */
    variant: {
      type: String as PropType<GlassIconVariant>,
      default: 'glass',
    },
  },
  setup(props) {
    const gradId = `v5b-gi-${useId()}`;
    return () => {
      const safeName: GlassIconName = isGlassIconName(props.name) ? props.name : 'overview';
      return h('svg', {
        xmlns: 'http://www.w3.org/2000/svg',
        class: 'v5b-glass-icon',
        width: props.size,
        height: props.size,
        viewBox: '0 0 20 20',
        fill: 'none',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
        'data-icon-name': safeName,
        'data-icon-theme': props.theme === 'auto' ? undefined : props.theme,
        'data-icon-variant': props.variant === 'mono' ? 'mono' : undefined,
        innerHTML: renderGlassIconInnerMarkup(safeName, gradId),
      });
    };
  },
});

export const BrandLogo = defineComponent({
  name: 'V5bBrandLogo',
  props: {
    size: {
      type: Number,
      default: 24,
    },
    wordmark: {
      type: [Boolean, String] as PropType<boolean | string>,
      default: false,
    },
    title: {
      type: String,
      default: 'Team ERP',
    },
  },
  setup(props) {
    const gradId = `v5b-logo-${useId()}`;
    return () => {
      const svg = h(
        'svg',
        {
          width: props.size,
          height: props.size,
          viewBox: '0 0 64 64',
          fill: 'none',
          'aria-hidden': props.wordmark ? 'true' : undefined,
          role: props.wordmark ? undefined : 'img',
          'aria-label': props.wordmark ? undefined : props.title,
          style: { display: 'block', flexShrink: 0 },
        },
        [
          h('defs', [
            h(
              'linearGradient',
              { id: gradId, x1: 12, y1: 12, x2: 54, y2: 52, gradientUnits: 'userSpaceOnUse' },
              [
                h('stop', { offset: '0%', class: 'v5b-logo-stop-0' }),
                h('stop', { offset: '48%', class: 'v5b-logo-stop-1' }),
                h('stop', { offset: '100%', class: 'v5b-logo-stop-2' }),
              ],
            ),
          ]),
          h('path', {
            fill: `url(#${gradId})`,
            'fill-rule': 'evenodd',
            d: V5B_LOGO_PATH_D,
          }),
        ],
      );

      const children = [svg];
      if (props.wordmark) {
        const text = typeof props.wordmark === 'string' ? props.wordmark : props.title;
        children.push(h('span', { class: 'v5b-logo-wordmark' }, text));
      }
      return h('span', { class: 'v5b-logo' }, children);
    };
  },
});

export const BrandEdge = defineComponent({
  name: 'V5bBrandEdge',
  setup() {
    return () => h('div', { class: 'v5b-brand-edge', 'aria-hidden': 'true' });
  },
});

export const AvateamDesignKit = {
  install(app: App): void {
    app.component('GlassIcon', GlassIcon);
    app.component('BrandLogo', BrandLogo);
    app.component('BrandEdge', BrandEdge);
  },
};

export * from './index.js';
