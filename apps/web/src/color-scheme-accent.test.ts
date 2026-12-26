// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./ui-prefs', () => ({ saveUiPrefs: vi.fn() }));

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'index.css'), 'utf8');
const root = () => document.documentElement.style;

async function load() {
  vi.resetModules();
  return import('./color-scheme');
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
});

describe('акцент по умолчанию = --primary DS v2', () => {
  it('пресет «Синий» совпадает с accent-solid светлой темы и выбран по умолчанию', async () => {
    const m = await load();
    const solid = /--ds-raw-light-accent-solid:\s*(#[0-9a-f]{6})/i.exec(css)?.[1]?.toLowerCase();
    expect(solid).toBeTruthy();
    expect(m.DEFAULT_ACCENT_COLOR).toBe(solid);
    expect(m.ACCENT_PRESETS.find((p) => p.name === 'Синий')?.accent).toBe(solid);
    expect(m.accent.value).toBe(m.DEFAULT_ACCENT_COLOR);
  });

  it('выбор «Синего» не ставит inline-переопределение — --primary остаётся токеном', async () => {
    const m = await load();
    m.setAccent('#d02b31');
    m.setAccent(m.DEFAULT_ACCENT_COLOR);
    expect(root().getPropertyValue('--primary')).toBe('');
    expect(localStorage.getItem('avateam-accent')).toBeNull();
    expect(m.accent.value).toBe(m.DEFAULT_ACCENT_COLOR);
  });

  it('другие пресеты применяют контрастные токены темы и сохраняются', async () => {
    const m = await load();
    const green = m.ACCENT_PRESETS.find((p) => p.name === 'Зелёный')!;
    m.setAccent(green.accent);
    expect(root().getPropertyValue('--primary')).toBe(green.light.primary);
    expect(root().getPropertyValue('--primary-foreground')).toBe(green.light.primaryForeground);
    expect(root().getPropertyValue('--ring')).toBe(green.light.ring);
    expect(localStorage.getItem('avateam-accent')).toBe(green.accent);
    expect(m.accent.value).toBe(green.accent);
  });

  it('сохранённый старый hex «Синего» #1f86c7 трактуется как по умолчанию', async () => {
    localStorage.setItem('avateam-accent', '#1f86c7');
    const m = await load();
    m.initColorScheme();
    expect(m.accent.value).toBe(m.DEFAULT_ACCENT_COLOR);
    expect(root().getPropertyValue('--primary')).toBe('');
  });

  it('сохранённый другой пресет (в том числе прежний hex) применяется при старте', async () => {
    localStorage.setItem('avateam-accent', '#7c3aed');
    const m = await load();
    const violet = m.ACCENT_PRESETS.find((p) => p.name === 'Фиолетовый')!;
    m.initColorScheme();
    expect(m.accent.value).toBe(violet.accent);
    expect(root().getPropertyValue('--primary')).toBe(violet.light.primary);
    expect(root().getPropertyValue('--ring')).toBe(violet.light.ring);
  });
});
