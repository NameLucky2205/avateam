import { computed, ref, type Ref } from 'vue';

// Плотность интерфейса: обычная (comfortable) или компактная (compact).
// Выставляет data-density="comfortable" | "compact" на document.documentElement
// и сохраняет выбор в localStorage['avateam-density'].

export const DENSITY_STORAGE_KEY = 'avateam-density';

export type UiDensity = 'comfortable' | 'compact';

const persistedMode = ref<UiDensity>('comfortable');
const previewOverride = ref<UiDensity | null>(null);

function readSavedDensity(): UiDensity {
  try {
    if (typeof localStorage === 'undefined') return 'comfortable';
    return localStorage.getItem(DENSITY_STORAGE_KEY) === 'compact' ? 'compact' : 'comfortable';
  } catch {
    return 'comfortable';
  }
}

function applyDensity(next: UiDensity): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-density', next);
}

/** Восстанавливает сохранённую плотность из localStorage и применяет data-density на <html>. */
export function initDensity(): UiDensity {
  const saved = readSavedDensity();
  previewOverride.value = null;
  persistedMode.value = saved;
  applyDensity(saved);
  return saved;
}

/** Переключает плотность интерфейса и сохраняет выбор в localStorage['avateam-density']. */
export function setDensity(next: UiDensity): void {
  const normalized: UiDensity = next === 'compact' ? 'compact' : 'comfortable';
  previewOverride.value = null;
  persistedMode.value = normalized;
  applyDensity(normalized);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DENSITY_STORAGE_KEY, normalized);
    }
  } catch {
    /* приватный режим / переполнение — выбор просто не сохранится */
  }
}

/** Временный предпросмотр плотности (для витрины UI-Kit) без записи в localStorage. */
export function previewDensity(next: UiDensity | null): void {
  previewOverride.value = next === null ? null : (next === 'compact' ? 'compact' : 'comfortable');
  applyDensity(previewOverride.value ?? persistedMode.value);
}

/** Текущая плотность интерфейса (только чтение). */
export const density: Readonly<Ref<UiDensity>> = computed(() => previewOverride.value ?? persistedMode.value);

initDensity();
