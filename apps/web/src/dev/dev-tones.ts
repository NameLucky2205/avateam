// Один набор тонов для меток «Разработки» (GitLab #402): какой признак каким
// цветом. Сами цвета — варианты Badge на переменных темы, здесь только правила.
import { intakeType, severityKey } from './intake-rows';
import type { SeveritySlaRiskLevel } from './severity-sla';

export type DevTone = 'danger' | 'warning' | 'success' | 'info' | 'amber' | 'neutral';

/** Цвет точки. */
export const DOT_CLASS: Readonly<Record<DevTone, string>> = {
  danger: 'bg-status-danger-icon',
  warning: 'bg-status-warning-icon',
  success: 'bg-status-success-icon',
  info: 'bg-status-info-icon',
  amber: 'bg-[var(--color-data-3)]',
  neutral: 'bg-muted-foreground',
};

export interface DevMark { label: string; tone: DevTone; dot?: DevTone }

/** Тип задачи: баг — красный, предложение — янтарный. */
export function typeMark(labels: readonly string[]): DevMark | null {
  const type = intakeType(labels);
  return type && { label: type.label, tone: type.tone === 'bug' ? 'danger' : 'amber' };
}

/**
 * Серьёзность: заливка цветом только у P0 и P1 — как на карточке доски (GitLab
 * #338). P2 отличается от P3 голубой точкой.
 */
export function severityTone(raw: string | null | undefined): Omit<DevMark, 'label'> {
  switch (severityKey(raw)) {
    case 'critical': return { tone: 'danger' };
    case 'high': return { tone: 'warning' };
    case 'medium': return { tone: 'neutral', dot: 'info' };
    default: return { tone: 'neutral' };
  }
}

/** Срок по серьёзности: нарушен — красный, скоро — жёлтый, иначе зелёный. */
export const slaTone = (level: SeveritySlaRiskLevel): DevTone => (level === 'breached' ? 'danger' : level === 'high' ? 'warning' : 'success');
