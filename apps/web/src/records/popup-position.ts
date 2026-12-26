// Расположение всплывающего списка (упоминания, команды «/») относительно каретки.
//
// Поле ввода комментария стоит у нижнего края окна, поэтому список, открытый
// «вниз», уходит за границу экрана и виден наполовину. Считаем положение честно:
// не помещается снизу — показываем сверху, не помещается справа — сдвигаем влево.

export interface Rect { left: number; top: number; bottom: number }
export interface Size { width: number; height: number }
export interface Viewport { width: number; height: number }

/** Отступ от края окна и от самой каретки. */
const GAP = 6;

export function popupPosition(rect: Rect, size: Size, viewport: Viewport): { left: number; top: number } {
  const belowTop = rect.bottom + GAP;
  const fitsBelow = belowTop + size.height <= viewport.height - GAP;

  // Сверху показываем, только если там действительно больше места: у самого
  // верха окна список так же обрежется, и переносить его туда незачем.
  const aboveTop = rect.top - size.height - GAP;
  const top = fitsBelow || aboveTop < GAP
    ? Math.min(belowTop, Math.max(GAP, viewport.height - size.height - GAP))
    : aboveTop;

  const maxLeft = viewport.width - size.width - GAP;
  const left = Math.max(GAP, Math.min(rect.left, maxLeft));

  return { left, top };
}
