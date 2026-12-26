import { t } from './i18n/core.js';

/** Координаты центра заданы относительно изображения после ориентации EXIF. */
export interface AvatarCrop {
  centerX: number;
  centerY: number;
  zoom: number;
}

export const DEFAULT_AVATAR_CROP: Readonly<AvatarCrop> = Object.freeze({ centerX: 0.5, centerY: 0.5, zoom: 1 });
export const AVATAR_MAX_ZOOM = 4;

export interface AvatarCropRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Одна геометрия для предпросмотра в браузере и вырезания оригинала на сервере. */
export function getAvatarCropRect(width: number, height: number, crop: AvatarCrop = DEFAULT_AVATAR_CROP): AvatarCropRect {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new RangeError(t('Недопустимые размеры изображения'));
  }
  if (!Number.isFinite(crop.centerX) || !Number.isFinite(crop.centerY) || !Number.isFinite(crop.zoom)
    || crop.centerX < 0 || crop.centerX > 1 || crop.centerY < 0 || crop.centerY > 1
    || crop.zoom < 1 || crop.zoom > AVATAR_MAX_ZOOM) {
    throw new RangeError(t('Недопустимые параметры кадра'));
  }
  const side = Math.max(1, Math.floor(Math.min(width, height) / crop.zoom));
  return {
    left: Math.max(0, Math.min(width - side, Math.round(crop.centerX * width - side / 2))),
    top: Math.max(0, Math.min(height - side, Math.round(crop.centerY * height - side / 2))),
    width: side,
    height: side,
  };
}

/** Центр не уходит за край, поэтому обратное движение сразу сдвигает фотографию. */
export function clampAvatarCrop(width: number, height: number, crop: AvatarCrop): AvatarCrop {
  const rect = getAvatarCropRect(width, height, {
    ...crop, centerX: Math.max(0, Math.min(1, crop.centerX)), centerY: Math.max(0, Math.min(1, crop.centerY)),
  });
  // Дробный центр сохраняется между pointermove: иначе медленный сдвиг каждый
  // раз округляется до нуля. Целые координаты нужны только итоговому кадру.
  const half = rect.width / 2;
  return {
    centerX: Math.max(half / width, Math.min(1 - half / width, crop.centerX)),
    centerY: Math.max(half / height, Math.min(1 - half / height, crop.centerY)),
    zoom: crop.zoom,
  };
}
