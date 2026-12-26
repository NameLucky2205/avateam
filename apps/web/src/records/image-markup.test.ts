// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { exportImage, imagePointLabel, isEditableImage, normalizedPoint, renderMarks, type Mark } from './image-markup';

const mark: Mark = { tool: 'cover', start: { x: 0.701, y: 0.601 }, end: { x: 0.109, y: 0.209 }, text: 'Текст' };

describe('локальные пометки на снимке', () => {
  it('масштабирует точку и ограничивает координаты краями снимка', () => {
    expect(normalizedPoint(99, 500, { left: 49, top: 100, width: 100, height: 200 })).toEqual({ x: 0.5, y: 1 });
    expect(normalizedPoint(5, 0, { left: 10, top: 0, width: 400, height: 600 })).toEqual({ x: 0, y: 0 });
  });
  it('закрашивает последним слоем всю область до целых пикселей при обратном выделении', () => {
    const rects: unknown[] = [];
    const context = {
      canvas: { width: 100, height: 100 }, fillStyle: '', clearRect: vi.fn(), drawImage: vi.fn(), strokeRect: vi.fn(),
      stroke: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), fillText: vi.fn(),
      measureText: () => ({ width: 20 }), fillRect(...rect: number[]) { rects.push([this.fillStyle, ...rect]); },
    };
    renderMarks(context as unknown as CanvasRenderingContext2D, {} as CanvasImageSource,
      [mark, { ...mark, tool: 'arrow' }, { ...mark, tool: 'text' }, { ...mark, tool: 'box' }]);
    expect(rects.at(-1)).toEqual(['#171717', 10, 20, 61, 41]);
    expect(context.stroke).toHaveBeenCalledOnce();
    expect(context.strokeRect).toHaveBeenCalledOnce();
    expect(context.fillText).toHaveBeenCalledOnce();
  });
  it('при экспорте вкладывает только новый растр и не возвращает оригинал при сбое', async () => {
    const source = new File(['sensitive'], 'исходник.webp', { type: 'image/webp' });
    const canvas = { toBlob: (cb: BlobCallback) => cb(new Blob(['clean'], { type: 'image/png' })) };
    const file = await exportImage(canvas as HTMLCanvasElement, source, false);
    expect(file).not.toBe(source);
    expect(await file.text()).toBe('clean');
    expect(file.name).toBe('исходник.png');
    await expect(exportImage({ toBlob: (cb: BlobCallback) => cb(null) } as HTMLCanvasElement, source, false)).rejects.toThrow();
  });
  it('снимки из буфера и файлы без MIME требуют подтверждения, документы проходят напрямую', () => {
    expect(isEditableImage(new File([], '', { type: 'image/png' }))).toBe(true);
    expect(isEditableImage(new File([], 'PHOTO.JPG'))).toBe(true);
    expect(isEditableImage(new File([], 'Смета.xlsx'))).toBe(false);
    expect(imagePointLabel({ imagePoint: { attachmentId: 5, version: 2, x: 0.5, y: 0.1 } })).toContain('версия 2 · X 50%, Y 10%');
    expect(imagePointLabel(undefined)).toBe('');
  });
});
