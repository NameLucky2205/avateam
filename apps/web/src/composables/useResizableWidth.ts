import { ref, type Ref } from 'vue';

/**
 * Ширина боковой панели, которую тянут мышью за край и которая запоминается.
 *
 * Общая для левой панели (папки почты, фильтры) и правой панели свойств
 * карточки: обе были жёсткой ширины, длинные названия обрезались многоточием,
 * а расширить панель было нечем (жучки владельца 09.12.2026).
 */
export interface PanelWidthSpec {
  /** Ключ в localStorage. */
  key: string;
  min: number;
  max: number;
  /** Ширина по умолчанию: без сохранённой, при сбросе и при мусоре в хранилище. */
  fallback: number;
}

/** С какой стороны панели ручка: у правой панели — слева, у левой — справа. */
export type HandleSide = 'left' | 'right';

const KEY_STEP = 16;

export function clampWidth(spec: PanelWidthSpec, px: number): number {
  return Math.min(spec.max, Math.max(spec.min, Math.round(px)));
}

export function parseWidth(spec: PanelWidthSpec, raw: string | null): number {
  if (raw == null || raw.trim() === '') return spec.fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? clampWidth(spec, n) : spec.fallback;
}

export interface ResizableWidth {
  width: Ref<number>;
  /** pointerdown на ручке: тянем до отпускания кнопки. */
  startResize: (e: PointerEvent) => void;
  /** Двойной щелчок по ручке — ширина по умолчанию. */
  reset: () => void;
  /** Клавиатура на ручке: стрелки — на 16 px, Home — по умолчанию. */
  onKey: (e: KeyboardEvent) => void;
}

export function useResizableWidth(spec: PanelWidthSpec, handle: HandleSide): ResizableWidth {
  const width = ref<number>(read());
  // Ручка справа: движение вправо расширяет; ручка слева — наоборот.
  const sign = handle === 'right' ? 1 : -1;

  function read(): number {
    try {
      return parseWidth(spec, localStorage.getItem(spec.key));
    } catch {
      return spec.fallback;
    }
  }

  function save(): void {
    try {
      localStorage.setItem(spec.key, String(width.value));
    } catch {
      // не смогли запомнить — ширина останется до перезагрузки
    }
  }

  function startResize(e: PointerEvent): void {
    e.preventDefault();
    // Захват курсора и запрет выделения: без них курсор «срывается» с ручки,
    // а страница начинает выделять текст.
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    const prevSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    const startX = e.clientX;
    const startWidth = width.value;
    const move = (ev: PointerEvent): void => {
      width.value = clampWidth(spec, startWidth + sign * (ev.clientX - startX));
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.style.userSelect = prevSelect;
      document.body.style.cursor = prevCursor;
      save();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function reset(): void {
    width.value = spec.fallback;
    save();
  }

  function onKey(e: KeyboardEvent): void {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (dir) width.value = clampWidth(spec, width.value + sign * dir * KEY_STEP);
    else if (e.key === 'Home') width.value = spec.fallback;
    else return;
    e.preventDefault();
    save();
  }

  return { width, startResize, reset, onKey };
}
