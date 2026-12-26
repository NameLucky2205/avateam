import { describe, expect, it } from 'vitest';
import { SECTIONS } from '@avateam/shared';
import {
  NAV_GROUPS, buildNavGroups, groupOf, groupOrderKey, groupTarget, mergeOrder, moveNavGroup, moveNavItem,
  orderOf, pickFallbackNavKey, placeNavGroup,
} from './nav-groups';

/** Вкладки владельца на проде 22.11.2026: девять типов записей и разделы. */
const OWNER_TABS = [
  { key: 'overview' },
  { key: 'type:task', base: 'task' },
  { key: 'type:deal', base: 'task' },
  { key: 'type:contract', base: 'task' },
  { key: 'type:contact', base: 'contact' },
  { key: 'type:project', base: 'project' },
  { key: 'type:counterparty', base: 'contact' },
  { key: 'type:ticket', base: 'task' },
  { key: 'type:meeting', base: 'task' },
  { key: 'type:lead', base: 'task' },
  { key: 'knowledge' },
  { key: 'channels' },
  { key: 'dev' },
  { key: 'mail' },
  { key: 'documents' },
  { key: 'calendar' },
  { key: 'chronicle' },
  { key: 'reports' },
  { key: 'finance' },
];

const keysOf = (groups: { key: string; items: { key: string }[] }[]) =>
  groups.map((g) => `${g.key}: ${g.items.map((t) => t.key).join(' ')}`);

describe('раскладка разделов по группам', () => {
  it('двадцать вкладок владельца складываются в девять групп по смыслу', () => {
    const groups = buildNavGroups(OWNER_TABS, []);

    // Почта, обращения и база знаний — порознь (решение владельца 22.11.2026):
    // личная переписка, очередь поддержки и справочник — разная работа.
    expect(keysOf(groups)).toEqual([
      'overview: overview chronicle',
      'work: type:task type:project calendar type:meeting',
      'sales: type:deal type:lead type:contact type:counterparty',
      'docs: documents type:contract',
      'mail: mail',
      'support: type:ticket channels',
      'knowledge: knowledge',
      'dev: dev',
      'analytics: reports finance',
    ]);
  });

  it('у каждого раздела из каталога доступа есть группа — новый раздел не пропадёт из шапки молча', () => {
    // «Настройка», «Админ» и «Ассистент» живут вне строки разделов: в меню
    // аватара и кнопкой справа.
    const offBar = new Set(['settings', 'admin', 'assistant']);
    const inBar = SECTIONS.map((s) => s.key).filter((k) => !offBar.has(k));
    const declared = new Set(NAV_GROUPS.flatMap((g) => g.items));

    expect(inBar.filter((k) => !declared.has(k))).toEqual([]);
  });

  it('«Ассистент» и «Админ» в строку разделов не попадают', () => {
    expect(groupOf('assistant')).toBeNull();
    expect(groupOf('admin')).toBeNull();
    expect(buildNavGroups([{ key: 'admin' }, { key: 'assistant' }], [])).toEqual([]);
  });

  it('новый тип записи встаёт в группу по своей основе: контакт — к продажам, остальное — к задачам', () => {
    expect(groupOf('type:supplier', 'contact')).toBe('sales');
    expect(groupOf('type:shipment', 'task')).toBe('work');
    expect(groupOf('type:program', 'project')).toBe('work');
    expect(groupOf('type:unknown')).toBe('work');
  });

  it('незнакомый раздел попадает в «Задачи», а не исчезает', () => {
    expect(groupOf('warehouse')).toBe('work');
  });

  it('скрытые вкладки выпадают, а группа без вкладок не показывается', () => {
    const groups = buildNavGroups(OWNER_TABS, [], ['reports', 'finance', 'type:contract']);

    expect(groups.map((g) => g.key)).not.toContain('analytics');
    expect(groups.find((g) => g.key === 'docs')?.items.map((t) => t.key)).toEqual(['documents']);
  });

  it('личный порядок действует и на группы, и на вкладки внутри группы', () => {
    const order = [groupOrderKey('support'), 'type:contact', 'type:lead', 'mail'];
    const groups = buildNavGroups(OWNER_TABS, order);

    expect(groups[0]?.key).toBe('support');
    expect(groups.find((g) => g.key === 'sales')?.items.map((t) => t.key))
      .toEqual(['type:contact', 'type:lead', 'type:deal', 'type:counterparty']);
  });

  it('прежний плоский порядок вкладок сохраняет смысл внутри групп', () => {
    // До групп владелец двигал вкладки по одной строке: «Сделка» стояла раньше «Лида».
    const flat = ['type:task', 'type:deal', 'type:lead', 'mail', 'overview'];
    const sales = buildNavGroups(OWNER_TABS, flat).find((g) => g.key === 'sales');

    expect(sales?.items.map((t) => t.key).slice(0, 2)).toEqual(['type:deal', 'type:lead']);
  });

  it('порядок, сохранённый при группе «Связь», не ломает шапку', () => {
    // До 22.11.2026 почта, обращения и база знаний жили в группе «Связь»
    // (group:comms). Её ключ остался в личном порядке у тех, кто двигал группы.
    // Почта, обращения и база знаний встают на место «Связи», а не в конец.
    const order = [groupOrderKey('overview'), groupOrderKey('comms' as never), groupOrderKey('work'), 'mail'];
    const groups = buildNavGroups(OWNER_TABS, order);

    expect(groups.map((g) => g.key).slice(0, 5)).toEqual(['overview', 'mail', 'support', 'knowledge', 'work']);
  });

  it('свой ключ новой группы главнее места «Связи»', () => {
    const order = [groupOrderKey('comms' as never), groupOrderKey('sales'), groupOrderKey('knowledge')];
    const groups = buildNavGroups(OWNER_TABS, order);

    expect(groups.map((g) => g.key).slice(0, 4)).toEqual(['mail', 'support', 'sales', 'knowledge']);
  });

  it('не меняет переданные массивы', () => {
    const tabs = OWNER_TABS.map((t) => ({ ...t }));
    const order = ['type:lead'];
    const frozenTabs = JSON.stringify(tabs);

    buildNavGroups(tabs, order, ['mail']);

    expect(JSON.stringify(tabs)).toBe(frozenTabs);
    expect(order).toEqual(['type:lead']);
  });
});

describe('перестановка', () => {
  const groups = buildNavGroups(OWNER_TABS, []);

  it('группа сдвигается на шаг, полный порядок пишет и группы, и вкладки', () => {
    const next = moveNavGroup(groups, 'sales', -1);

    expect(next.map((g) => g.key).slice(0, 3)).toEqual(['overview', 'sales', 'work']);
    expect(orderOf(next).slice(0, 3)).toEqual([groupOrderKey('overview'), 'overview', 'chronicle']);
    expect(groups.map((g) => g.key)[1]).toBe('work');
  });

  it('вкладка сдвигается только среди своей группы', () => {
    const next = moveNavItem(groups, 'type:deal', 1);
    const sales = next.find((g) => g.key === 'sales');

    expect(sales?.items.map((t) => t.key)).toEqual(['type:lead', 'type:deal', 'type:contact', 'type:counterparty']);
  });

  it('сдвиг за край ничего не меняет', () => {
    expect(moveNavGroup(groups, 'overview', -1)).toBe(groups);
    expect(moveNavItem(groups, 'type:counterparty', 1)).toBe(groups);
    expect(moveNavItem(groups, 'nope', 1)).toBe(groups);
  });

  it('перетаскивание ставит группу перед другой или в конец', () => {
    expect(placeNavGroup(groups, 'analytics', 'work').map((g) => g.key).slice(0, 3))
      .toEqual(['overview', 'analytics', 'work']);
    expect(placeNavGroup(groups, 'overview', null).map((g) => g.key).at(-1)).toBe('overview');
    expect(placeNavGroup(groups, 'work', 'work')).toBe(groups);
  });
});

describe('слияние личного порядка', () => {
  it('ключи, которых нет на этом устройстве, остаются на своих местах', () => {
    // «Финансы» на ноутбуке закрыты, а на рабочем компьютере открыты: сдвиг
    // группы на ноутбуке не должен стереть их место.
    const previous = ['group:overview', 'overview', 'finance', 'group:sales', 'type:lead'];
    const next = ['group:sales', 'type:lead', 'group:overview', 'overview'];

    expect(mergeOrder(previous, next)).toEqual(['group:sales', 'type:lead', 'finance', 'group:overview', 'overview']);
  });

  it('новые ключи встают в конец', () => {
    expect(mergeOrder(['a', 'x'], ['b', 'a'])).toEqual(['b', 'x', 'a']);
    expect(mergeOrder([], ['a', 'b'])).toEqual(['a', 'b']);
  });

  it('не меняет переданные массивы', () => {
    const previous = ['a', 'x'];
    const next = ['a'];

    mergeOrder(previous, next);

    expect(previous).toEqual(['a', 'x']);
    expect(next).toEqual(['a']);
  });
});

describe('куда ведёт нажатие на группу', () => {
  const sales = buildNavGroups(OWNER_TABS, []).find((g) => g.key === 'sales')!;

  it('в раздел, где человек был в этой группе последним', () => {
    expect(groupTarget(sales, 'type:contact')?.key).toBe('type:contact');
  });

  it('в первый раздел группы, если последнего нет или он теперь скрыт', () => {
    expect(groupTarget(sales, undefined)?.key).toBe('type:deal');
    expect(groupTarget(sales, 'mail')?.key).toBe('type:deal');
  });
});

describe('RBAC: скрытие пустых групп и безопасный стартовый раздел', () => {
  it('полностью скрывает группы с 0 доступных разделов (Продажи, Документы, Обращения, Задачи)', () => {
    // Разработчик: только Обзор, Задачи/Проекты/Календарь и Разработка — Продажи/Документы/Обращения/Почта/Аналитика скрыты.
    const devTabs = [
      { key: 'overview' },
      { key: 'type:task', base: 'task' },
      { key: 'type:project', base: 'project' },
      { key: 'calendar' },
      { key: 'dev' },
    ];
    const devGroups = buildNavGroups(devTabs, []);
    expect(devGroups.map((g) => g.key)).toEqual(['overview', 'work', 'dev']);
    expect(devGroups.every((g) => g.items.length > 0)).toBe(true);

    // Поддержка 1-я линия: нет Задач, нет Документов, нет Разработки, нет Аналитики.
    const supportL1Tabs = [
      { key: 'type:ticket', base: 'task' },
      { key: 'channels' },
      { key: 'mail' },
    ];
    const supportGroups = buildNavGroups(supportL1Tabs, []);
    expect(supportGroups.map((g) => g.key)).toEqual(['mail', 'support']);
    expect(supportGroups.map((g) => g.key)).not.toContain('work');
    expect(supportGroups.map((g) => g.key)).not.toContain('sales');
    expect(supportGroups.map((g) => g.key)).not.toContain('docs');
  });

  it('выбирает #view=dev для разработчика без «Обзора» и #view=type:ticket для 1-й линии без «Обзора»', () => {
    const devTabs = [
      { key: 'type:project', base: 'project' },
      { key: 'calendar' },
      { key: 'dev' },
    ];
    expect(
      pickFallbackNavKey({
        accessibleTabs: devTabs,
        navGroups: buildNavGroups(devTabs, []),
        permissionRoleKey: 'dev-role',
      }),
    ).toBe('dev');

    const supportL1Tabs = [
      { key: 'type:contact', base: 'contact' },
      { key: 'type:ticket', base: 'task' },
      { key: 'channels' },
      { key: 'mail' },
    ];
    expect(
      pickFallbackNavKey({
        accessibleTabs: supportL1Tabs,
        navGroups: buildNavGroups(supportL1Tabs, []),
        permissionRoleKey: 'support-l1',
      }),
    ).toBe('type:ticket');
  });

  it('выбирает «Обзор», если он доступен, и никогда не застревает на запрещённом type:task', () => {
    const withOverview = [{ key: 'overview' }, { key: 'type:ticket', base: 'task' }];
    expect(pickFallbackNavKey({ accessibleTabs: withOverview, permissionRoleKey: 'support-l1' })).toBe('overview');

    const mailOnly = [{ key: 'mail' }];
    expect(
      pickFallbackNavKey({
        accessibleTabs: mailOnly,
        navGroups: buildNavGroups(mailOnly, []),
      }),
    ).toBe('mail');

    // Полностью закрытый пользователь без типов и разделов → безопасный экран about, а не type:task.
    expect(pickFallbackNavKey({ accessibleTabs: [], navGroups: [] })).toBe('about');
  });
});
