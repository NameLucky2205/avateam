import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { projectLogoUrl } from './project-logo.js';
import { AVATAR_STORED_MAX_BYTES, normalizeAvatar } from '../user-avatar.js';

describe('логотип проекта (GitLab #372)', () => {
  it('адрес несёт версию картинки; без правильного хэша логотипа нет', () => {
    const hash = 'a'.repeat(64);
    expect(projectLogoUrl(7, hash)).toBe(`/api/projects/7/logo?v=${hash}`);
    expect(projectLogoUrl(7, null)).toBeNull();
    expect(projectLogoUrl(7, 'не хэш')).toBeNull();
  });

  it('любая картинка приводится к квадратному JPEG 256×256 не больше 64 КБ; не картинка отклоняется', async () => {
    const png = await sharp({ create: { width: 900, height: 300, channels: 4, background: { r: 20, g: 90, b: 200, alpha: 0.5 } } })
      .png().toBuffer();
    const jpeg = await normalizeAvatar(png);
    const meta = await sharp(jpeg).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 256, 256]);
    expect(jpeg.length).toBeLessThanOrEqual(AVATAR_STORED_MAX_BYTES);
    await expect(normalizeAvatar(Buffer.from('<svg onload="alert(1)"/>'))).rejects.toMatchObject({ status: 415 });
  });
});
