import { t } from '@/i18n';
export interface Point { x: number; y: number }
export type MarkTool = 'arrow' | 'box' | 'text' | 'cover';
export interface Mark {
  tool: MarkTool;
  start: Point;
  end: Point;
  text: string;
}

export const clamp = (n: number) => Math.min(1, Math.max(0, n));

export function normalizedPoint(x: number, y: number, rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>): Point {
  return { x: clamp((x - rect.left) / Math.max(1, rect.width)), y: clamp((y - rect.top) / Math.max(1, rect.height)) };
}

export function isEditableImage(file: File): boolean {
  return /^image\/(png|jpe?g|gif|webp|bmp|avif)$/i.test(file.type)
    || ((!file.type || file.type === 'application/octet-stream') && /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(file.name));
}

export function renderMarks(ctx: CanvasRenderingContext2D, image: CanvasImageSource, marks: Mark[]): void {
  const { width, height } = ctx.canvas;
  const line = Math.max(3, Math.round(Math.max(width, height) / 370));
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  ctx.lineWidth = line;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#e11d48';
  ctx.fillStyle = '#e11d48';
  for (const mark of marks) {
    const x = mark.start.x * width;
    const y = mark.start.y * height;
    const endX = mark.end.x * width;
    const endY = mark.end.y * height;
    if (mark.tool === 'box') {
      ctx.strokeRect(x, y, endX - x, endY - y);
    } else if (mark.tool === 'arrow') {
      const angle = Math.atan2(endY - y, endX - x);
      const size = line * 5;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(endX, endY);
      for (const delta of [-0.5, 0.5]) {
        ctx.moveTo(endX, endY);
        ctx.lineTo(endX - size * Math.cos(angle + delta), endY - size * Math.sin(angle + delta));
      }
      ctx.stroke();
    } else if (mark.tool === 'text') {
      ctx.font = `bold ${line * 5}px sans-serif`;
      ctx.textBaseline = 'top';
      const box = Math.min(width, ctx.measureText(mark.text).width + 2 * line);
      const left = Math.max(0, Math.min(x, width - box));
      const top = Math.max(0, Math.min(y, height - line * 8));
      ctx.fillStyle = '#e11d48';
      ctx.fillRect(left, top, box, line * 8);
      ctx.fillStyle = '#fff';
      ctx.fillText(mark.text, left + line, top + line, Math.max(1, box - 2 * line));
    }
  }
  // Непрозрачная заливка в финальном растре, с округлением наружу до целых пикселей.
  // Исходные пиксели и метаданные не попадают в экспорт.
  ctx.fillStyle = '#171717';
  for (const mark of marks) {
    if (mark.tool !== 'cover') continue;
    const x = Math.floor(Math.min(mark.start.x, mark.end.x) * width);
    const y = Math.floor(Math.min(mark.start.y, mark.end.y) * height);
    ctx.fillRect(x, y, Math.ceil(Math.max(mark.start.x, mark.end.x) * width) - x,
      Math.ceil(Math.max(mark.start.y, mark.end.y) * height) - y);
  }
}

export function exportImage(canvas: HTMLCanvasElement, original: File, jpeg: boolean): Promise<File> {
  const type = jpeg ? 'image/jpeg' : 'image/png';
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (!blob || !blob.size || blob.type !== type) {
      reject(new Error(t('Не удалось сохранить пометки. Файл не отправлен.')));
      return;
    }
    const filename = (original.name || t('снимок')).replace(/\.[^.]*$/, '') + (jpeg ? '.jpg' : '.png');
    resolve(new File([blob], filename, { type }));
  }, type, 0.9));
}

export function imagePointLabel(payload: unknown): string {
  const p = (payload as { imagePoint?: Point & { attachmentId: number; version: number } } | undefined)?.imagePoint;
  if (!p || !Number.isSafeInteger(p.version) || !Number.isSafeInteger(p.attachmentId)
      || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return '';
  return t('Снимок #{v0} · версия {v1} · X {v2}%, Y {v3}%', { v0: p.attachmentId, v1: p.version, v2: Math.round(p.x * 100), v3: Math.round(p.y * 100) });
}
