# `@avateam/design-kit` (v2.3.0 — V5-B Optical Design System)

Shared V5-B optical brand tokens, **257 three-layer vector glass SVG icons** (`20×20` master, `1.5 px` stroke), V5-B Peak + Orbit brand logos, **Vue 3 components**, **framework-agnostic Custom Elements (Web Components)**, and the machine-readable **`UI_KIT_MANIFEST`** (**23 registered UI primitives** + `GlassIcon` = 24 catalog entries) for AVATEAM (Team ERP) and Figma.

## What's Inside

- **257 Layered V5-B Vector SVG Icons** (`assets/icons/svg/*.svg`, `GlassIcon`, `<v5b-glass-icon>`):
  - **3 semantic vector layers** per icon:
    1. `.v5b-gi-glass` — translucent V5-B optical fill (`0.18` rest → `0.32` hover → `0.38` pressed → `0.34` selected)
    2. `.v5b-gi-stroke` — crisp `currentColor` structural contour (`1.5 px` on `20×20` master)
    3. `.v5b-gi-accent` — V5-B optical prism landmark (`#5865f2 → #0095c7 → #0ea366` in Light, `#8f98ff → #6be4ff → #6dffb0` in Dark)
  - Supports `glass` (default) and `mono` (`currentColor`) variants; automatically adapts inside solid Primary and Destructive buttons.
  - Directly drag-and-drop importable into **Figma** as editable vector components (`assets/icons/svg/*.svg`).
- **Machine-Readable `UI_KIT_MANIFEST` (`@avateam/design-kit/manifest`)**:
  - Registers all **23 UI primitives** (`Button`, `ButtonGroup`, `SegmentedControl`, `Toolbar`, `Banner`, `Badge`, `Progress`, `Toaster / toast`, `Input`, `Textarea`, `Label`, `Checkbox`, `Select`, `Card`, `Separator`, `Table`, `Avatar`, `Tabs`, `Dialog`, `Sheet`, `DropdownMenu`, `Popover`, `Tooltip`) plus `GlassIcon` (24 total entries) with variants, sizes, tones, accessibility contracts, and anti-pattern guidance.
  - Consumed by the in-app UI-Kit showcase (`#view=ui-kit`), CI guard tests, developers, and AI coding agents.
- **V5-B Brand Logos** (`assets/logo/{logo-light,logo-dark,favicon}.svg`, `<BrandLogo />`, `<BrandEdge />`, `<v5b-logo>`, `<v5b-brand-edge>`).
- **CSS Design & State Tokens** (`@avateam/design-kit/tokens.css`) covering **Light**, **Dark** (`html.dark`), and **High-Contrast** (`html.hc`) themes, **Comfortable / Compact** densities, all 6 interactive states (`default`, `hover`, `pressed`, `focus`, `selected`, `disabled`), and `prefers-reduced-motion`.

## Usage

### Vue 3 (`@avateam/design-kit/vue`)

```ts
import '@avateam/design-kit/tokens.css';
import { GlassIcon, BrandLogo, BrandEdge, AvateamDesignKit } from '@avateam/design-kit/vue';

// Optional global plugin registration:
// app.use(AvateamDesignKit);
```

```vue
<template>
  <BrandEdge />
  <BrandLogo :size="24" wordmark="Team ERP" />
  <GlassIcon name="sales" :size="20" />
  <GlassIcon name="check" :size="16" variant="mono" />
</template>
```

### Framework-Agnostic Custom Elements (`@avateam/design-kit/elements`)

Works natively in React, Vue, Svelte, Astro, Angular, and plain HTML with zero framework runtime required:

```ts
import '@avateam/design-kit/tokens.css';
import { registerDesignKitElements } from '@avateam/design-kit/elements';

registerDesignKitElements();
```

```html
<v5b-brand-edge></v5b-brand-edge>
<v5b-logo size="28" wordmark="Team ERP"></v5b-logo>
<v5b-glass-icon name="shield" size="20"></v5b-glass-icon>
<v5b-glass-icon name="plus" size="16" variant="mono"></v5b-glass-icon>
```

### Machine-Readable UI-Kit Manifest (`@avateam/design-kit/manifest`)

```ts
import { UI_KIT_MANIFEST, UI_KIT_VERSION, findUiKitComponent } from '@avateam/design-kit/manifest';

console.log(UI_KIT_VERSION, UI_KIT_MANIFEST.iconCount); // "2.3.0", 257
const btn = findUiKitComponent('button');
```

### Core Helpers (`@avateam/design-kit`)

```ts
import {
  GLASS_ICON_NAMES,
  V5B_SPECTRUM,
  glassIconForKey,
  buildGlassIconSvg,
  buildV5bLogoSvg,
} from '@avateam/design-kit';

const iconName = glassIconForKey('deal'); // "sales"
const svgMarkup = buildGlassIconSvg(iconName, { size: 20 });
```

## CLI (`avateam-design-kit`)

```bash
# List all 257 bundled V5-B vector glass icons
npx avateam-design-kit list

# Print the UI-Kit component catalog (for developers and AI agents)
npx avateam-design-kit components

# Output the full machine-readable UI_KIT_MANIFEST as JSON
npx avateam-design-kit manifest

# Copy Figma-ready SVG icons and brand logos into a static directory
npx avateam-design-kit copy-assets ./public
```

> Note: Inside the monorepo, build the package first (`pnpm --filter @avateam/design-kit build`) before running `components` or `manifest`.
