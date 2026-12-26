import { cva, type VariantProps } from 'class-variance-authority';

export { default as Button } from './Button.vue';

/**
 * Единая кнопка UI-Kit v2.2.0 (V5-B):
 * 6 состояний (Default / Hover / Pressed / Focus / Selected / Disabled),
 * 3 темы (Light / Dark / High Contrast) и 2 плотности (--v5b-density-control-h).
 * Selected ограничен :enabled, чтобы disabled-кнопка никогда не красилась активной,
 * а текст использует --color-text-accent (WCAG AA на всех 9 схемах и AAA в HC).
 */
const selectedClasses =
  'enabled:data-[selected=true]:bg-[var(--v5b-selected-bg)] enabled:data-[selected=true]:border-[var(--v5b-selected-border)] enabled:data-[selected=true]:text-text-accent enabled:aria-[pressed=true]:bg-[var(--v5b-selected-bg)] enabled:aria-[pressed=true]:border-[var(--v5b-selected-border)] enabled:aria-[pressed=true]:text-text-accent';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium transition-[background-color,border-color,color,box-shadow,transform] motion-hover outline-none focus-visible:focus-ring motion-safe:active:translate-y-[0.5px] disabled:pointer-events-none aria-busy:cursor-progress aria-busy:opacity-60 aria-invalid:invalid-field [&_svg]:pointer-events-none [&_svg:not(.v5b-glass-icon)]:size-4 [&_svg]:shrink-0 cursor-pointer',
  {
    variants: {
      variant: {
        default:
          'border border-transparent bg-primary text-primary-foreground shadow-xs hover:bg-primary-hover active:state-pressed disabled:border-border disabled:bg-surface-subtle disabled:text-muted-foreground/60 disabled:shadow-none',
        destructive:
          'border border-transparent bg-destructive text-destructive-foreground shadow-xs hover:state-hover active:state-pressed disabled:border-border disabled:bg-surface-subtle disabled:text-muted-foreground/60 disabled:shadow-none',
        'destructive-soft':
          'border border-[var(--v5b-destructive-soft-border)] bg-[var(--v5b-destructive-soft-bg)] text-[var(--v5b-destructive-soft-fg)] hover:bg-[var(--v5b-destructive-soft-hover)] active:state-pressed disabled:border-border disabled:bg-surface-subtle disabled:text-muted-foreground/60',
        outline:
          `border border-control bg-surface-card text-foreground shadow-xs hover:border-control-hover hover:bg-surface-hover active:bg-surface-selected ${selectedClasses} disabled:border-border disabled:bg-surface-subtle disabled:text-muted-foreground/60 disabled:shadow-none`,
        secondary:
          `border border-border bg-surface-subtle text-foreground hover:border-control-hover hover:bg-surface-hover active:bg-surface-selected ${selectedClasses} disabled:border-border disabled:bg-surface-subtle disabled:text-muted-foreground/60`,
        ghost:
          `border border-transparent bg-transparent text-foreground hover:bg-surface-hover active:bg-surface-selected ${selectedClasses} disabled:text-muted-foreground/50`,
        link:
          'border border-transparent text-primary underline-offset-4 hover:underline active:bg-none motion-safe:active:translate-y-0 disabled:text-muted-foreground/50',
      },
      size: {
        default: 'h-[var(--v5b-density-control-h,2.25rem)] px-4 py-1.5',
        sm: 'h-8 px-3 text-xs',
        xs: 'h-7 px-2.5 text-xs',
        lg: 'h-10 px-6',
        icon: 'h-[var(--v5b-density-control-h,2.25rem)] w-[var(--v5b-density-control-h,2.25rem)]',
        'icon-sm': 'h-8 w-8',
        'icon-xs': 'h-7 w-7',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

export type ButtonVariants = VariantProps<typeof buttonVariants>;
