// @vitest-environment happy-dom
// Общие цвета «Разработки» (GitLab #402): метки, кружки людей, полоса приоритета.
import { describe, expect, it } from 'vitest';
import { SOFT_TONES } from '@/components/ui/soft-tones';
import { avatarColor, avatarTone, tagStyle } from './board-avatars';
import { priorityFill } from './board-colors';
import { legendGroups } from './board-legend';
import { severityTone, typeMark } from './dev-tones';
import { contrast, oklabToRgb, rowBackgrounds, toneColors } from './theme-colors.test-helper';

/** Контраст белого текста на цвете oklch(L C h). */
function contrastWithWhite(color: string): number {
  const [L, C, hue] = color.match(/[\d.]+/g)!.map(Number) as [number, number, number];
  const angle = (hue * Math.PI) / 180;
  return contrast([1, 1, 1], oklabToRgb([L, C * Math.cos(angle), C * Math.sin(angle)]));
}

describe('заливка меток и кружков', () => {
  const tones = Object.entries(SOFT_TONES);

  it.each(['light', 'dark'] as const)('текст на заливке читается: не ниже 4,5:1 (%s)', (theme) => {
    for (const [tone, classes] of tones) {
      const { bg, text } = toneColors(classes, theme);
      expect(contrast(bg, text), tone).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('в тёмной теме заливка отличается от строки — обычной, выбранной и под указателем: не ниже 1,25:1', () => {
    for (const [tone, classes] of tones) {
      for (const [row, background] of Object.entries(rowBackgrounds('dark'))) {
        expect(contrast(toneColors(classes, 'dark').bg, background), `${tone}, строка ${row}`).toBeGreaterThanOrEqual(1.25);
      }
    }
  });
});

describe('метки', () => {
  it('цветом залиты только P0 и P1; P2 — серая с голубой точкой, P3 — просто серая', () => {
    expect(severityTone('P0')).toEqual({ tone: 'danger' });
    expect(severityTone('P1')).toEqual({ tone: 'warning' });
    expect(severityTone('P2')).toEqual({ tone: 'neutral', dot: 'info' });
    expect(severityTone('P3')).toEqual({ tone: 'neutral' });
  });

  it('баг и предложение разного цвета, без типа метки нет', () => {
    expect(typeMark(['type::bug'])).toEqual({ label: 'Баг', tone: 'danger' });
    expect(typeMark(['type::feature'])).toEqual({ label: 'Предложение', tone: 'amber' });
    expect(typeMark(['frontend'])).toBeNull();
  });
});

describe('кружки людей', () => {
  const names = Array.from({ length: 300 }, (_, i) => `Сотрудник ${i}`);

  it('плотный и светлый цвет одного имени — всегда одна и та же пара, всех оттенков по восемь', () => {
    const pairs = new Map<string, Set<number>>();
    for (const name of names) {
      const tones = pairs.get(avatarColor(name)) ?? new Set<number>();
      pairs.set(avatarColor(name), tones.add(avatarTone(name)));
    }
    expect(pairs.size).toBe(8);
    expect([...pairs.values()].every((tones) => tones.size === 1)).toBe(true);
    expect(new Set([...pairs.values()].flatMap((tones) => [...tones])).size).toBe(8);
  });

  it('белые буквы читаются на каждом из восьми плотных цветов: не ниже 4,5:1', () => {
    for (const color of new Set(names.map(avatarColor))) {
      expect(contrastWithWhite(color), color).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(['light', 'dark'] as const)('чипы тегов читаются с контрастом >= 5.0:1 (%s)', (theme) => {
    const parseColorMix = (expr: string, bg: [number, number, number], fg: [number, number, number]): [number, number, number] => {
      const m = expr.match(/color-mix\(in oklab,\s*oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)\)\s+(\d+)%,\s*var\((--(?:background|foreground))\)\)/);
      if (!m) throw new Error(`Неожиданный стиль тега: ${expr}`);
      const [L, C, hue, pct] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]) / 100];
      const rad = (hue * Math.PI) / 180;
      const base: [number, number, number] = [L, C * Math.cos(rad), C * Math.sin(rad)];
      const other = m[5] === '--background' ? bg : fg;
      const mixed: [number, number, number] = [
        base[0] * pct + other[0] * (1 - pct),
        base[1] * pct + other[1] * (1 - pct),
        base[2] * pct + other[2] * (1 - pct),
      ];
      return [...oklabToRgb(mixed)] as [number, number, number];
    };
    const themeOklab = theme === 'light'
      ? { bg: [0.982, -0.001, -0.002] as [number, number, number], fg: [0.260, -0.001, -0.006] as [number, number, number] }
      : { bg: [0.199, 0, 0] as [number, number, number], fg: [0.950, -0.001, -0.004] as [number, number, number] };
    const samples = ['дом', 'работа', 'клиент', 'фронт', 'бэк', 'срочно', 'релиз', 'инфра', ...Array.from({ length: 24 }, (_, i) => `tag-${i}`)];
    const seen = new Set<string>();
    for (const tag of samples) {
      const s = tagStyle(tag);
      const key = `${s.backgroundColor}|${s.color}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const bgRgb = parseColorMix(s.backgroundColor!, themeOklab.bg, themeOklab.fg);
      const fgRgb = parseColorMix(s.color!, themeOklab.bg, themeOklab.fg);
      expect(contrast(bgRgb, fgRgb), `${tag} (${theme})`).toBeGreaterThanOrEqual(5.0);
    }
    expect(seen.size).toBe(8);
  });
});

describe('приоритет на карточке', () => {
  it('приоритет — только полоса слева, без заливки', () => {
    for (const priority of [1, 2, 3]) {
      const style = priorityFill(priority, false);
      expect(style.boxShadow).toContain('inset 4px 0 0 0');
      expect(style.backgroundColor).toBeUndefined();
    }
    expect(priorityFill(null, false)).toEqual({});
  });

  it('замороженная карточка залита целиком', () => {
    expect(priorityFill(null, true).backgroundColor).toBeTruthy();
  });

  it('в легенде приоритет и серьёзность — разные группы', () => {
    const groups = legendGroups({ hasGit: false, priority: true, overdue: true, date: true, ttype: true, subtasks: true, assignee: true, estimate: true, tags: true });
    const severity = groups.find((g) => g.key === 'severity')!;
    const color = groups.find((g) => g.key === 'color')!;
    expect(color.title).toBe('Приоритет — полоса слева');
    expect(color.items.map((i) => i.text).join()).not.toMatch(/P[0-3]|серьёзн/i);
    expect(severity.items.map((i) => i.text).join()).not.toMatch(/приоритет/i);
  });
});
