/**
 * @avateam/design-kit/elements — Framework-agnostic Custom Elements (Web Components).
 * Works natively in React, Vue, Svelte, Astro, Angular, and plain HTML.
 */
import {
  buildGlassIconSvg,
  isGlassIconName,
  V5B_LOGO_PATH_D,
  type GlassIconName,
  type GlassIconVariant,
} from './index.js';

let elSeq = 0;

export class V5bGlassIconElement extends HTMLElement {
  static observedAttributes = ['name', 'size', 'theme', 'variant'];

  connectedCallback(): void {
    this.render();
  }

  attributeChangedCallback(): void {
    this.render();
  }

  private render(): void {
    const rawName = this.getAttribute('name') ?? 'overview';
    const name: GlassIconName = isGlassIconName(rawName) ? rawName : 'overview';
    const size = Math.max(8, Number(this.getAttribute('size') ?? 20) || 20);
    const theme = this.getAttribute('theme');
    const variant: GlassIconVariant = this.getAttribute('variant') === 'mono' ? 'mono' : 'glass';
    const gid = `v5b-el-gi-${++elSeq}`;

    this.setAttribute('aria-hidden', 'true');
    if (theme === 'light' || theme === 'dark') this.setAttribute('data-icon-theme', theme);
    else this.removeAttribute('data-icon-theme');
    if (variant === 'mono') this.setAttribute('data-icon-variant', 'mono');
    else this.removeAttribute('data-icon-variant');
    this.style.display = 'inline-flex';
    this.style.verticalAlign = 'middle';
    this.innerHTML = buildGlassIconSvg(name, { size, gradientId: gid, variant });
  }
}

export class V5bLogoElement extends HTMLElement {
  static observedAttributes = ['size', 'wordmark'];

  connectedCallback(): void {
    this.render();
  }

  attributeChangedCallback(): void {
    this.render();
  }

  private render(): void {
    const size = Math.max(12, Number(this.getAttribute('size') ?? 24) || 24);
    const wordmark = this.getAttribute('wordmark');
    const gid = `v5b-el-logo-${++elSeq}`;
    this.classList.add('v5b-logo');

    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 64 64');
    svg.setAttribute('fill', 'none');
    svg.style.display = 'block';
    svg.style.flexShrink = '0';

    const defs = document.createElementNS(ns, 'defs');
    const grad = document.createElementNS(ns, 'linearGradient');
    grad.setAttribute('id', gid);
    grad.setAttribute('x1', '12');
    grad.setAttribute('y1', '12');
    grad.setAttribute('x2', '54');
    grad.setAttribute('y2', '52');
    grad.setAttribute('gradientUnits', 'userSpaceOnUse');

    for (const [offset, cls] of [
      ['0%', 'v5b-logo-stop-0'],
      ['48%', 'v5b-logo-stop-1'],
      ['100%', 'v5b-logo-stop-2'],
    ] as const) {
      const stop = document.createElementNS(ns, 'stop');
      stop.setAttribute('offset', offset);
      stop.setAttribute('class', cls);
      grad.appendChild(stop);
    }
    defs.appendChild(grad);
    svg.appendChild(defs);

    const path = document.createElementNS(ns, 'path');
    path.setAttribute('fill', `url(#${gid})`);
    path.setAttribute('fill-rule', 'evenodd');
    path.setAttribute('d', V5B_LOGO_PATH_D);
    svg.appendChild(path);

    this.innerHTML = '';
    this.appendChild(svg);

    if (wordmark !== null) {
      const span = document.createElement('span');
      span.className = 'v5b-logo-wordmark';
      span.textContent = wordmark || 'Team ERP';
      this.appendChild(span);
    }
  }
}

export class V5bBrandEdgeElement extends HTMLElement {
  connectedCallback(): void {
    this.classList.add('v5b-brand-edge');
    this.setAttribute('aria-hidden', 'true');
  }
}

export function registerDesignKitElements(): void {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('v5b-glass-icon')) {
    customElements.define('v5b-glass-icon', V5bGlassIconElement);
  }
  if (!customElements.get('v5b-logo')) {
    customElements.define('v5b-logo', V5bLogoElement);
  }
  if (!customElements.get('v5b-brand-edge')) {
    customElements.define('v5b-brand-edge', V5bBrandEdgeElement);
  }
}

export * from './index.js';
