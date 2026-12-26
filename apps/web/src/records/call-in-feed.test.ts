// Звонок в ленте карточки обращения показывает итог разговора и проигрыватель.
//
// Карточка — файл на несколько тысяч строк без собственного теста, а звонки в
// ней рисует не CommentItem, а участок «Прочие действия». Первая версия
// встроила проигрыватель в CommentItem — и в ленте его не оказалось. Этот тест
// держит вставку на месте: именно в участке прочих действий, для действия-звонка.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./RecordDetailPanel.vue', import.meta.url), 'utf8');

describe('звонок в ленте карточки', () => {
  it('итог звонка и проигрыватель стоят в участке «Прочие действия», перед файлами действия', () => {
    const start = source.indexOf('v-for="a in otherActions"');
    expect(start).toBeGreaterThan(-1);
    const block = source.slice(start, source.indexOf('<!-- реакции + добавить реакцию -->', start));
    const summary = block.indexOf('<CallSummary v-if="a.type === \'call\'" :action-id="a.id" :payload="a.payload ?? null" />');
    expect(summary).toBeGreaterThan(-1);
    expect(block.indexOf('<ActionFiles :payload="a.payload" />')).toBeGreaterThan(summary);
  });

  it('компонент подключён в карточке', () => {
    expect(source).toContain("import CallSummary from '../channels/CallSummary.vue';");
  });
});
