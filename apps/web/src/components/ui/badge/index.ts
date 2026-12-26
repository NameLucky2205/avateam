import { cva, type VariantProps } from 'class-variance-authority';
import { SOFT_TONES } from '../soft-tones';

export { default as Badge } from './Badge.vue';

// Метки состояния: заливка без обводки, текст и точка — того же тона. Цвета — в ui/soft-tones.ts.
const soft = 'rounded-full border-transparent py-0 text-[13px] font-normal leading-5 gap-1.5';

export const badgeVariants = cva(
  'inline-flex items-center justify-center rounded-md border px-2 py-0.5 text-xs font-medium leading-4 w-fit whitespace-nowrap shrink-0 gap-1 transition-colors outline-none focus-visible:focus-ring',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary/12 text-[var(--color-accent-text)] dark:bg-primary/18',
        secondary: 'border-border/60 bg-secondary/80 text-secondary-foreground',
        destructive: 'border-status-danger-border bg-status-danger-bg text-status-danger-fg',
        outline: 'border-control/90 bg-surface-card text-foreground',
        'soft-danger': `${soft} ${SOFT_TONES.danger}`,
        'soft-warning': `${soft} ${SOFT_TONES.warning}`,
        'soft-success': `${soft} ${SOFT_TONES.success}`,
        'soft-info': `${soft} ${SOFT_TONES.info}`,
        'soft-amber': `${soft} ${SOFT_TONES.data3}`,
        'soft-neutral': `${soft} ${SOFT_TONES.neutral}`,
        plain: `${soft} border-border ${SOFT_TONES.plain}`,
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

export type BadgeVariants = VariantProps<typeof badgeVariants>;
