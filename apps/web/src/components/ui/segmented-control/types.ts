export type SegmentedMode = 'radio' | 'tab' | 'toggle';
export type SegmentedSize = 'xs' | 'sm' | 'default';

export interface SegmentedOption<V extends string | number = string> {
  readonly value: V;
  readonly label: string;
  readonly title?: string;
  readonly disabled?: boolean;
  readonly badge?: string | number;
  readonly testId?: string;
}
