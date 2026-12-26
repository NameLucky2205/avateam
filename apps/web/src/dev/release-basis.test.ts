// @vitest-environment happy-dom
// Основание для «Готово» и предупреждение перед ним (GitLab #384).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import type { RecordGit, ReleaseState } from '../api';
import DevBlockedMoveDialog from './DevBlockedMoveDialog.vue';
import DevGitPanel from './DevGitPanel.vue';
import { earlyCloseBulkQuestion, earlyCloseWarning, findEarlyCloses, releaseBasis } from './release-basis';

const mocks = vi.hoisted(() => ({ recordLinks: vi.fn(), recordGit: vi.fn() }));
vi.mock('../api', () => ({ api: { recordLinks: mocks.recordLinks, recordGit: mocks.recordGit } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const onProd: ReleaseState = { stage: 'Прод', kind: 'prod', live: true, ready: true, since: '2026-12-13T09:05:00Z', reached: null };
const onTest: ReleaseState = { ...onProd, live: false, ready: false, since: null, reached: 'Тест' };
const git = (release: ReleaseState | null): RecordGit => ({ commits: [], mrs: [], branches: [], release });
const day = (iso: string | null) => (iso ?? '').slice(0, 10);

let app: App | undefined;
let host: HTMLDivElement;
const flush = async () => {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((done) => setTimeout(done, 0));
    await nextTick();
  }
};
const $ = <T extends Element = HTMLElement>(name: string) => document.querySelector<T>(`[data-test="${name}"]`);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordLinks.mockResolvedValue([]);
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => { app?.unmount(); app = undefined; host.remove(); });

describe('слова', () => {
  it('основание есть, только когда работа закончена и код на последнем этапе', () => {
    expect(releaseBasis(onProd, day)).toBe('Код на проде с 2026-12-13');
    expect(releaseBasis({ ...onProd, kind: 'preprod', stage: 'Препрод' }, day)).toBe('Код на этапе «Препрод» с 2026-12-13');
    expect(releaseBasis({ ...onProd, ready: false }, day)).toBeNull();
    for (const none of [onTest, null, undefined]) expect(releaseBasis(none, day)).toBeNull();
  });

  it('предупреждение — только когда код есть, но не доехал', () => {
    expect(earlyCloseWarning(onTest)).toBe('Код задачи ещё не на проде: дошёл до этапа «Тест».');
    expect(earlyCloseWarning({ ...onTest, reached: null })).toBe('Код задачи ещё не на проде: пока никуда не выложен.');
    for (const none of [onProd, { ...onProd, ready: false }, null, undefined]) expect(earlyCloseWarning(none)).toBeNull();
  });

  it('массовое завершение называет задачи с невыложенным кодом; ошибка чтения не мешает', async () => {
    const load = async (id: number): Promise<RecordGit> => {
      if (id === 3) throw new Error('нет сети');
      return git(id === 1 ? onTest : id === 2 ? onProd : null);
    };
    const early = await findEarlyCloses([1, 2, 3, 4], load);
    expect(early).toEqual([1]);
    expect(earlyCloseBulkQuestion(early)).toContain('AVA-1 ещё не выложен до конца');
  });
});

describe('«Путь до прода»: основание и закрытие одним действием', () => {
  const finish = vi.fn();
  async function panel(release: ReleaseState | null, over: Record<string, unknown> = {}): Promise<void> {
    app = createApp({ setup: () => () => h(DevGitPanel, { recordId: 5, title: 'Отчёт', git: git(release), canChange: true, onFinish: finish, ...over }) });
    app.mount(host);
    await flush();
  }

  it('код на проде — строка с датой и кнопка «Готово»', async () => {
    await panel(onProd);
    expect($('release-basis')!.textContent).toMatch(/Код на проде с 13\.12\.2026/);
    $('release-finish')!.click();
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it('без права правки — только строка', async () => {
    await panel(onProd, { canChange: false });
    expect($('release-basis')).not.toBeNull();
    expect($('release-finish')).toBeNull();
  });

  it.each([['код на тесте', onTest, {}], ['схемы нет', null, {}], ['задача закрыта', onProd, { closed: true }]])('%s — строки нет', async (_, release, over) => {
    await panel(release, over);
    expect($('release-basis')).toBeNull();
  });
});

describe('вопрос перед «Готово»', () => {
  type Dialog = { ask: (source: unknown, column?: string) => Promise<boolean> };
  async function dialog(): Promise<Dialog> {
    const el = ref<Dialog | null>(null);
    app = createApp({ setup: () => () => h(DevBlockedMoveDialog, { ref: el }) });
    app.mount(host);
    await flush();
    return el.value!;
  }

  it('код ещё не на проде: предупреждает, но закрыть даёт', async () => {
    mocks.recordGit.mockResolvedValue(git(onTest));
    const d = await dialog();
    const answer = d.ask(5);
    await flush();
    expect($('early-close-warning')!.textContent).toContain('Код задачи ещё не на проде: дошёл до этапа «Тест»');
    expect(document.body.textContent).toContain('Код ещё не выложен до конца');
    $('blocked-drop-confirm')!.click();
    expect(await answer).toBe(true);
  });

  it('отказ оставляет задачу открытой', async () => {
    mocks.recordGit.mockResolvedValue(git(onTest));
    const answer = (await dialog()).ask(5);
    await flush();
    $('blocked-drop-cancel')!.click();
    expect(await answer).toBe(false);
  });

  it('блокер и невыложенный код — один вопрос про оба', async () => {
    mocks.recordGit.mockResolvedValue(git(onTest));
    mocks.recordLinks.mockResolvedValue([{ kind: 'depends', dir: 'out', otherId: 8, otherTitle: 'Сборка', otherOpen: true }]);
    void (await dialog()).ask(5);
    await flush();
    expect($('blocked-drop-dialog')!.textContent).toContain('Ждёт AVA-8');
    expect($('early-close-warning')).not.toBeNull();
  });

  it.each([['кода или схемы нет', git(null)], ['код на проде', git(onProd)]])('%s — закрывает без вопроса', async (_, value) => {
    mocks.recordGit.mockResolvedValue(value);
    expect(await (await dialog()).ask(5)).toBe(true);
  });

  it('состояние кода не прочиталось — закрытию не мешает', async () => {
    mocks.recordGit.mockRejectedValue(new Error('нет сети'));
    expect(await (await dialog()).ask(5)).toBe(true);
  });

  it('плитка доски: состояние кода читает, только когда сервер пометил карточку', async () => {
    mocks.recordGit.mockResolvedValue(git(onTest));
    const d = await dialog();
    expect(await d.ask({ id: 5 }, 'Готово')).toBe(true);
    expect(mocks.recordGit).not.toHaveBeenCalled();
    void d.ask({ id: 5, git: { unreleased: true } }, 'Готово');
    await flush();
    expect(mocks.recordGit).toHaveBeenCalledExactlyOnceWith(5);
    expect($('early-close-warning')).not.toBeNull();
  });
});
