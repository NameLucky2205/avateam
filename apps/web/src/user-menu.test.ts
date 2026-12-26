import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'vue/compiler-sfc';

/*
 * Меню пользователя в шапке — не модальное (GitLab #144).
 *
 * Модальное меню reka-ui закрывало от мыши и от дерева доступности всю
 * страницу: под открытым меню «Настройки доски» не нажималась, первый клик
 * только закрывал меню, а QA видел, что меню «перекрывает кнопку». Проверено
 * в браузере на макете API (21.10.2026): с :modal="false" клик по «Настройкам
 * доски» при открытом меню закрывает меню и открывает настройки.
 *
 * Собирать всю оболочку App.vue ради одного свойства тяжело, поэтому проверяем
 * разметку: у DropdownMenu с триггером «Меню пользователя» стоит :modal="false".
 */
interface Node { type: number; tag?: string; props?: Prop[]; children?: Node[] }
interface Prop { type: number; name: string; value?: { content: string }; arg?: { content: string }; exp?: { content: string } }

const ELEMENT = 1;
const ATTRIBUTE = 6;
const DIRECTIVE = 7;

function* elements(node: Node): Generator<Node> {
  if (node.type === ELEMENT) yield node;
  for (const child of node.children ?? []) yield* elements(child);
}

function attr(node: Node, name: string): string | undefined {
  return node.props?.find((p) => p.type === ATTRIBUTE && p.name === name)?.value?.content;
}

function bound(node: Node, name: string): string | undefined {
  return node.props?.find((p) => p.type === DIRECTIVE && p.name === 'bind' && p.arg?.content === name)?.exp?.content;
}

describe('меню пользователя в шапке (GitLab #144)', () => {
  it('не модальное: страница под открытым меню остаётся нажимаемой', () => {
    const source = readFileSync(new URL('./App.vue', import.meta.url), 'utf8');
    const template = parse(source).descriptor.template!.ast as unknown as Node;
    const menus = [...elements(template)].filter((n) => n.tag === 'DropdownMenu');
    const userMenu = menus.find((menu) => [...elements(menu)]
      .some((n) => n.tag === 'DropdownMenuTrigger'
        && (attr(n, 'aria-label') === 'Меню пользователя' || bound(n, 'aria-label')?.includes('Меню пользователя'))));
    expect(userMenu, 'в App.vue нет меню с триггером «Меню пользователя»').toBeDefined();
    expect(bound(userMenu!, 'modal')).toBe('false');
  });
});
