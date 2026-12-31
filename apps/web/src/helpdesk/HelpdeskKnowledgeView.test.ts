// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import type { KbSpace, KbSpaceInfo } from '../api/kb';
import { readHash } from '../records/view-hash';

const devWikiProps = vi.hoisted(() => ({
  last: null as Record<string, unknown> | null,
  history: [] as Array<Record<string, unknown>>,
}));

vi.mock('../dev/DevWiki.vue', () => ({
  default: defineComponent({
    name: 'DevWikiStub',
    props: ['boards', 'initialPageId', 'canManageSpace', 'space', 'hashMode'],
    emits: ['open-record', 'article-navigated'],
    setup(props, { emit }) {
      const snap = {
        space: props.space,
        initialPageId: props.initialPageId,
        canManageSpace: props.canManageSpace,
        hashMode: props.hashMode,
      };
      devWikiProps.last = snap;
      devWikiProps.history.push(snap);
      return () => h('div', { 'data-test': 'dev-wiki-stub', 'data-space': props.space }, [
        h('button', {
          type: 'button',
          'data-test': 'stub-open-article',
          onClick: () => emit('article-navigated', props.space === 'wiki' ? 101 : 202),
        }, 'open'),
      ]);
    },
  }),
}));

vi.mock('../api', () => ({
  api: {
    helpdeskKnowledge: {
      updateAccess: vi.fn(),
    },
  },
}));

import HelpdeskKnowledgeView from './HelpdeskKnowledgeView.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

beforeEach(() => {
  devWikiProps.last = null;
  devWikiProps.history = [];
  history.replaceState(null, '', '/#view=knowledge');
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

describe('HelpdeskKnowledgeView (#305 единый вход и переключатель пространств)', () => {
  it('сотруднику без доступа к поддержке показывает только «Компания» и скрывает «Поддержку»', async () => {
    const spaces: KbSpaceInfo[] = [
      { key: 'wiki', label: 'Компания', canRead: true, canManage: false },
      { key: 'helpdesk', label: 'Поддержка', canRead: false, canManage: false },
    ];
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(HelpdeskKnowledgeView, {
        spaces,
        access: { canRead: false, canManage: false, teamIds: [] },
        accessError: '',
        initialSpace: null,
        initialPageId: null,
        teams: [],
        canReturnToTickets: false,
      }),
    });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="kb-space-wiki"]')).not.toBeNull();
    expect(host.querySelector('[data-test="kb-space-helpdesk"]')).toBeNull();
    expect(host.querySelector('[data-test="dev-wiki-stub"]')?.getAttribute('data-space')).toBe('wiki');
    expect(devWikiProps.last).toMatchObject({ space: 'wiki', hashMode: 'knowledge', canManageSpace: false });
    expect(readHash('space')).toBe('wiki');
  });

  it('администратор переключает «Компания» ↔ «Поддержка», синхронизируя hash и сохраняя статьи пространств', async () => {
    const spaces: KbSpaceInfo[] = [
      { key: 'wiki', label: 'Компания', canRead: true, canManage: true },
      { key: 'helpdesk', label: 'Поддержка', canRead: true, canManage: true },
    ];
    const spaceRef = ref<KbSpace | null>(null);
    const pageRef = ref<number | null>(null);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(HelpdeskKnowledgeView, {
        spaces,
        access: { canRead: true, canManage: true, teamIds: [] },
        accessError: '',
        initialSpace: spaceRef.value,
        initialPageId: pageRef.value,
        teams: [],
        canReturnToTickets: true,
        'onSpace-changed': (s: KbSpace) => { spaceRef.value = s; },
        'onArticle-navigated': (id: number | null) => { pageRef.value = id; },
      }),
    });
    app.mount(host);
    await flush();

    expect(host.querySelector('[data-test="kb-space-wiki"]')).not.toBeNull();
    expect(host.querySelector('[data-test="kb-space-helpdesk"]')).not.toBeNull();
    expect(devWikiProps.last?.space).toBe('wiki');

    // Открываем статью #101 в «Компании».
    host.querySelector<HTMLButtonElement>('[data-test="stub-open-article"]')!.click();
    await flush();
    expect(pageRef.value).toBe(101);

    // Переключаемся в «Поддержку».
    host.querySelector<HTMLButtonElement>('[data-test="kb-space-helpdesk"]')!.click();
    await flush();
    expect(devWikiProps.last).toMatchObject({ space: 'helpdesk', initialPageId: null, hashMode: 'knowledge' });
    expect(readHash('space')).toBe('helpdesk');
    expect(readHash('article')).toBeNull();

    // Возвращаемся в «Компанию» — статья #101 восстанавливается без потери.
    host.querySelector<HTMLButtonElement>('[data-test="kb-space-wiki"]')!.click();
    await flush();
    expect(devWikiProps.last).toMatchObject({ space: 'wiki', initialPageId: 101 });
    expect(readHash('space')).toBe('wiki');
    expect(readHash('article')).toBe('101');
  });

  it('сохраняет обратную совместимость старой ссылки #view=knowledge&article=42 без space=', async () => {
    history.replaceState(null, '', '/#view=knowledge&article=42');
    const spaces: KbSpaceInfo[] = [
      { key: 'wiki', label: 'Компания', canRead: true, canManage: true },
      { key: 'helpdesk', label: 'Поддержка', canRead: true, canManage: true },
    ];
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(HelpdeskKnowledgeView, {
        spaces,
        access: { canRead: true, canManage: true, teamIds: [] },
        accessError: '',
        initialSpace: null,
        initialPageId: 42,
        teams: [],
        canReturnToTickets: false,
      }),
    });
    app.mount(host);
    await flush();

    expect(devWikiProps.last).toMatchObject({ space: 'helpdesk', initialPageId: 42, hashMode: 'knowledge' });
  });

  it('рендерит управление доступом через Popover и чекбоксы с явным aria-label', async () => {
    const spaces: KbSpaceInfo[] = [
      { key: 'helpdesk', label: 'Поддержка', canRead: true, canManage: true },
    ];
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(HelpdeskKnowledgeView, {
        spaces,
        access: { canRead: true, canManage: true, teamIds: [1] },
        accessError: '',
        initialSpace: 'helpdesk',
        initialPageId: null,
        teams: [
          { id: 1, name: 'Первая линия', membersCount: 3 } as never,
          { id: 2, name: 'Инженеры', membersCount: 5 } as never,
        ],
        canReturnToTickets: false,
      }),
    });
    app.mount(host);
    await flush();

    expect(host.querySelector('details')).toBeNull();
    const trigger = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Доступ к базе знаний'),
    );
    expect(trigger).not.toBeUndefined();
    trigger!.click();
    await flush();

    const checkboxes = [...document.body.querySelectorAll<HTMLElement>('[role="checkbox"]')];
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0]?.getAttribute('aria-label')).toContain('Первая линия');
    expect(checkboxes[1]?.getAttribute('aria-label')).toContain('Инженеры');
  });
});
