import { cva, type VariantProps } from 'class-variance-authority';

export { default as Banner } from './Banner.vue';

export const bannerVariants = cva(
  'flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm leading-snug',
  {
    variants: {
      tone: {
        neutral: 'border-[var(--tone-neutral-border)] bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-fg)]',
        info: 'border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-fg)]',
        success: 'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-fg)]',
        warning: 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-fg)]',
        danger: 'border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-fg)]',
      },
    },
    defaultVariants: { tone: 'info' },
  },
);

export type BannerVariants = VariantProps<typeof bannerVariants>;
export type BannerTone = NonNullable<BannerVariants['tone']>;
