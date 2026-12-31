// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, createApp, nextTick, ref, type App } from 'vue';
vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref(null) }));
vi.mock('./use-record-presence', () => ({ RECORD_PRESENCE_TTL: 45_000, useRecordPresence: vi.fn() }));
vi.mock('./use-record-visits', () => ({ useRecordVisits: vi.fn() }));
import { currentUser } from '../auth';
import { useRecordPresence } from './use-record-presence';
import { useRecordVisits } from './use-record-visits';
import type { RecordViewer } from './record-presence-api';
import RecordPresence from './RecordPresence.vue';

const viewers = ref<Array<RecordViewer & { expiresAt: number }>>([]);
const ready = ref(true);
const error = ref('');
const person = (userId: number, name: string): RecordViewer & { expiresAt: number } => ({
  userId, name, avatarUrl: null, enteredAt: '2026-11-20T00:00:00Z', lastSeenAt: '2026-11-20T00:00:00Z', expiresAt: Date.now() + 45_000,
});
const self = () => person(1, 'Алексей Лебедев');
let app: App | undefined;
let host: HTMLDivElement | undefined;
async function mount(extra: Record<string, unknown> = {}) {
  host = document.createElement('div'); document.body.append(host);
  app = createApp(RecordPresence, { recordId: 60995, ...extra }); app.mount(host);
  await new Promise((done) => setTimeout(done, 0)); await nextTick();
}
function lamps() { return Array.from(host?.querySelectorAll('[aria-label="Сейчас смотрят запись"] .presence-lamp') ?? []); }
function avatarTitles() { return lamps().map((lamp) => lamp.parentElement?.getAttribute('title') ?? ''); }
beforeEach(() => {
  vi.clearAllMocks(); viewers.value = []; ready.value = true; error.value = '';
  currentUser.value = { id: 1, role: 'member', name: 'Алексей Лебедев', login: 'alexey', isStaff: true };
  vi.mocked(useRecordPresence).mockReturnValue({
    viewers: computed(() => viewers.value), ready, error, now: ref(Date.now()), serverOffset: ref(0), refresh: vi.fn().mockResolvedValue(undefined),
  });
  vi.mocked(useRecordVisits).mockReturnValue({
    items: ref([]), nextCursor: ref(null), loading: ref(false), error: ref(''),
    load: vi.fn().mockResolvedValue(undefined), retry: vi.fn().mockResolvedValue(undefined),
  });
});
afterEach(() => { app?.unmount(); app = undefined; host?.remove(); host = undefined; });

describe('аватары сотрудников, которые смотрят запись', () => {
  it('показывает собственный аватар с зелёным индикатором, даже когда больше никого нет', async () => {
    viewers.value = [self()]; await mount();
    expect(lamps()).toHaveLength(1);
    expect(lamps()[0]?.classList.contains('bg-status-success-icon')).toBe(true);
    expect(lamps()[0]?.classList.contains('motion-presence')).toBe(true);
    expect(lamps()[0]?.parentElement?.querySelector('.border-2')).not.toBeNull();
    expect(lamps()[0]?.parentElement?.textContent).toContain('АЛ');
    expect(avatarTitles()[0]).toContain('Алексей Лебедев (вы)');
    expect(host?.textContent).toContain('Сейчас смотрите только вы');
  });

  it('считает и показывает собственный аватар вместе с коллегами', async () => {
    viewers.value = [person(2, 'Анна Петрова'), self(), person(3, 'Олег Шиллер')]; await mount();
    expect(lamps()).toHaveLength(3);
    expect(avatarTitles().join(' ')).toContain('Алексей Лебедев (вы)');
    expect(avatarTitles().join(' ')).toContain('Анна Петрова');
    expect(avatarTitles().join(' ')).toContain('Олег Шиллер');
    expect(host?.textContent).toContain('Сейчас смотрят: 3');
  });

  it('оставляет свой аватар видимым первым, если сервер вернул его после первых пяти сотрудников', async () => {
    viewers.value = [...Array.from({ length: 6 }, (_, i) => person(i + 2, `Коллега ${i + 2}`)), self()];
    await mount();
    expect(lamps()).toHaveLength(5);
    expect(avatarTitles()[0]).toContain('Алексей Лебедев (вы)');
    expect(host?.textContent).toContain('Сейчас смотрят: 7');
    expect(host?.textContent).toContain('+2');
  });

  it('до подтверждения присутствия не придумывает собственный аватар или зелёный индикатор', async () => {
    ready.value = false; await mount();
    expect(lamps()).toHaveLength(0);
    expect(host?.querySelector('.presence-lamp')).toBeNull();
    expect(host?.textContent).toContain('Проверяем присутствие…');
    ready.value = true; await nextTick();
    expect(lamps()).toHaveLength(0);
  });

  it('при ошибке и пустом списке показывает причину без ложного зелёного присутствия', async () => {
    error.value = 'Не удалось обновить присутствие'; await mount();
    expect(host?.querySelector('.presence-lamp')).toBeNull();
    expect(host?.textContent).toContain('Не удалось обновить присутствие');
    expect(host?.textContent).toContain('Повторить');
  });
});

// GitLab #337: в шапке карточки задачи присутствие стоит в одну строку с
// кнопками, а «История посещений» открывается из меню «…» карточки.
describe('плотный вид для шапки карточки задачи', () => {
  const historyButton = () => Array.from(host?.querySelectorAll('button') ?? []).find((b) => b.textContent?.includes('История посещений'));

  it('обычный вид по-прежнему показывает кнопку «История посещений»', async () => {
    viewers.value = [self()]; await mount();
    expect(historyButton()).toBeDefined();
  });

  it('аватары и индикатор те же, подпись короткая, полная — в подсказке; своей кнопки истории нет', async () => {
    viewers.value = [self(), person(2, 'Анна Петрова')]; await mount({ compact: true });
    expect(lamps()).toHaveLength(2);
    expect(avatarTitles()[0]).toContain('Алексей Лебедев (вы)');
    expect(host?.textContent).toContain('смотрят: 2');
    expect(host?.textContent).not.toContain('Сейчас смотрят');
    expect(host?.querySelector('[title="Сейчас смотрят: 2"]')).not.toBeNull();
    expect(historyButton()).toBeUndefined();
  });

  it('ошибку присутствия и «Повторить» в плотном виде не прячет', async () => {
    error.value = 'Не удалось проверить присутствие'; await mount({ compact: true });
    expect(host?.textContent).toContain('Не удалось проверить присутствие');
    expect(Array.from(host?.querySelectorAll('button') ?? []).some((b) => b.textContent?.includes('Повторить'))).toBe(true);
  });
});
