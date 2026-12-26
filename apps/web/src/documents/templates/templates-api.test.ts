import { beforeEach, describe, expect, it, vi } from 'vitest';
const { req } = vi.hoisted(() => ({ req: vi.fn().mockResolvedValue({}) }));
vi.mock('../../http', () => ({ req }));
import { templatesApi } from './templates-api';
beforeEach(() => req.mockClear());

describe('загрузка шаблона передаёт активность без второго PATCH', () => {
  it.each([undefined, true, false])('isActive=%s сохраняется в query как строка', async (isActive) => {
    const file = new File(['synthetic'], 'Черновик.docx');
    await templatesApi.create(file, { name: 'Договор', isActive });
    expect(req).toHaveBeenCalledTimes(1);
    const [path, input] = req.mock.calls[0]!;
    const url = new URL(path, 'https://example.invalid');
    expect(url.searchParams.get('isActive')).toBe(isActive === undefined ? null : String(isActive));
    expect(input).toMatchObject({ method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } });
  });
});
