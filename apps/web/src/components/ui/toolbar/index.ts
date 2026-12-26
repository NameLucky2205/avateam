import { cva, type VariantProps } from 'class-variance-authority';

export { default as Toolbar } from './Toolbar.vue';
export { default as ToolbarGroup } from './ToolbarGroup.vue';
export { default as ToolbarSeparator } from './ToolbarSeparator.vue';

export const toolbarVariants = cva(
  'flex flex-wrap items-center gap-[var(--v5b-density-gap,0.5rem)] text-sm',
  {
    variants: {
      variant: {
        default:
          'rounded-lg border border-[var(--v5b-toolbar-border)] bg-[var(--v5b-toolbar-bg)] px-2.5 py-1.5 text-foreground',
        selection:
          'rounded-lg border border-[var(--v5b-selected-border)] bg-[var(--v5b-selected-bg)] px-2.5 py-1.5 text-text-accent',
        plain: 'px-0 py-0 text-foreground',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

export type ToolbarVariants = VariantProps<typeof toolbarVariants>;
