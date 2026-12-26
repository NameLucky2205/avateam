import { describe, expect, it } from 'vitest';
import { nodeIsPatched, runtimeInfo } from './node-version.js';

/**
 * #286: ноябрьский выпуск безопасности Node.js (11.11.2026) закрыт в 22.23.5,
 * 24.22.3 и 26.13.1; до него — октябрьский (#282). Ветка 20.x не исправлена и не будет. По этому признаку администратор
 * видит, закрыты ли уязвимости на сервере.
 */
describe('Node с исправлениями безопасности', () => {
  it.each(['22.23.5', '22.24.0', '24.22.3', '24.22.4', '24.23.0', '26.13.1', '26.14.0', '27.0.0', 'v24.22.3'])('%s — закрыт', (v) => {
    expect(nodeIsPatched(v)).toBe(true);
  });

  it.each(['20.19.5', '22.23.4', '24.22.1', '24.22.2', '23.11.0', '25.9.0', '26.12.1', '26.13.0', 'мусор'])('%s — не закрыт', (v) => {
    expect(nodeIsPatched(v)).toBe(false);
  });

  it('сводка содержит версию процесса и признак', () => {
    expect(runtimeInfo()).toEqual({ node: process.versions.node, patched: nodeIsPatched(process.versions.node) });
  });
});
