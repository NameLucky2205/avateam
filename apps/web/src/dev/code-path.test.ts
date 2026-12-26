// Слова и пороги «Кода и выкладки» (GitLab #394).
import { describe, expect, it } from 'vitest';
import { branchRow, buildRow, deploymentRow, elapsed, mrRow, pathSteps, spanLabel, taskIdFrom } from './code-path';
import { ago, codePath, deployment, NOW, request } from './code-path.fixture';

const p = codePath();
const tasks = new Map(p.tasks.map((t) => [t.id, t]));
const step = (key: string, path = p) => pathSteps(path, NOW).find((s) => s.key === key)!;

describe('сроки', () => {
  it('прошло времени — одной крупной единицей', () => {
    expect([0.001, 0.2, 5, 24, 72, 264].map((h) => elapsed(ago(h), NOW))).toEqual(['только что', '12 мин', '5 ч', '1 день', '3 дня', '11 дней']);
  });
  it('средний срок: нет данных — так и сказано', () => {
    expect([null, 0.5, 7.4, 74].map(spanLabel)).toEqual(['нет данных', '30 мин', '7,4 ч', '3,1 дн.']);
  });
});

describe('шаги пути', () => {
  it('этапы — из схемы: сколько назвали, столько и шагов', () => {
    expect(pathSteps(p, NOW).map((s) => s.title)).toEqual(['Ветки', 'Ревью', 'Сборка', 'Тест', 'Прод']);
    expect(pathSteps(codePath({ stages: [], scheme: 'none' }), NOW)).toHaveLength(3);
  });
  it('на каждом шаге видно, где застряло', () => {
    expect(step('branches')).toMatchObject({ value: '2', note: 'без задачи: 1 · давно без правок: 1', state: { label: 'внимание' } });
    expect(step('review')).toMatchObject({ value: '3', state: { label: 'просрочено: 1', tone: 'bad' } });
    expect(step('review').note).toContain('дольше всех 5 дней');
    expect(step('builds')).toMatchObject({ value: '1', note: 'идёт: 1 · ждёт раннера: 0', state: { label: 'упало: 1' } });
    expect(step('stage-11')).toMatchObject({ value: 'a1b2c3d4', note: 'ветка test · стоит 20 ч · задач: 1', state: { label: 'не выложено: 1' } });
    expect(step('stage-12')).toMatchObject({ value: 'v3.4.2', note: 'откат · стоит 1 день' });
  });
  it('выкладок не было — прочерк и «нет данных», а не ноль', () => {
    const stages = [{ ...p.stages[1]!, waiting: null, targets: [{ ...p.stages[1]!.targets[0]!, current: null }] }];
    expect(step('stage-12', codePath({ stages }))).toMatchObject({ value: '—', note: 'выкладок ещё не было', state: { label: 'нет данных' } });
  });
  it('неудачная выкладка важнее остального', () => {
    const stages = [{ ...p.stages[1]!, targets: [{ ...p.stages[1]!.targets[0]!, latest: deployment({ status: 'failed' }) }] }];
    expect(step('stage-12', codePath({ stages })).state).toEqual({ label: 'выкладка не прошла', tone: 'bad' });
  });
  it('список пришёл не целиком — число по нему названо нижней границей', () => {
    expect(step('branches', codePath({ branches: { ...p.branches, total: 900 } })).note).toContain('без задачи: не меньше 1');
  });
});

describe('строки', () => {
  it('ветка без задачи помечена и привязывается; с задачей — нет', () => {
    const [orphan, own] = p.branches.items.map((b) => branchRow(b, p, tasks, NOW));
    expect(orphan).toMatchObject({ pill: { label: 'нет задачи' }, bind: { title: 'импорт' }, time: '12 дней' });
    expect(own).toMatchObject({ pill: null, bind: null, note: '4 коммита · Анна Орлова' });
    expect(own!.tasks.map((t) => t.id)).toEqual([102]);
  });
  it('MR: ждёт дольше трёх дней — просрочен; выпуск без задачи — не ошибка', () => {
    const label = (over: Parameters<typeof request>[0]) => mrRow(request(over), p, tasks, NOW).pill?.label;
    expect(label({})).toBe('ждёт ревью');
    expect(label({ since: ago(73) })).toBe('ждёт слишком долго');
    expect(label({ since: ago(73), state: 'draft' })).toBe('черновик');
    expect(label({ build: { status: 'failed', url: '' } })).toBe('сборка упала');
    expect(label({ orphan: true, taskIds: [] })).toBe('нет задачи');
    // Просрочка важнее, но что задачи нет — всё равно сказано.
    expect(mrRow(request({ orphan: true, taskIds: [], since: ago(73) }), p, tasks, NOW).note).toContain('без задачи');
    const release = mrRow(request({ orphan: true, taskIds: [], release: true }), p, tasks, NOW);
    expect(release).toMatchObject({ bind: null, pill: { label: 'ждёт ревью' } });
    expect(release.note).toContain('выпуск');
  });
  it('сборка: раннер назван, долгая очередь и потерянный итог видны', () => {
    const b = p.builds.items[0]!;
    expect(buildRow(b, p, tasks, NOW)).toMatchObject({ note: '№ 9001 · unit на runner-1', pill: { label: 'идёт' } });
    expect(buildRow({ ...b, status: 'pending', since: ago(1) }, p, tasks, NOW).pill?.label).toBe('очередь стоит');
    expect(buildRow({ ...b, lost: true }, p, tasks, NOW).pill?.label).toBe('итог не пришёл');
  });
  it('выкладка: этап, версия и откат; имя репозитория — только когда их несколько', () => {
    expect(deploymentRow(deployment({ rollback: true }), p, tasks, NOW)).toMatchObject({ title: 'Прод · v3.4.2', note: 'production · a1b2c3d4e5', pill: { label: 'откат' } });
    // Имя ветки версией не называем; скрытую сервером ветку не упоминаем вовсе.
    expect(deploymentRow(deployment({ ref: 'main' }), p, tasks, NOW)).toMatchObject({ title: 'Прод · a1b2c3d4', note: 'production · ветка main' });
    expect(deploymentRow(deployment({ ref: '' }), p, tasks, NOW)).toMatchObject({ title: 'Прод · a1b2c3d4', note: 'production' });
    const two = codePath({ repos: [...p.repos, { id: 2, name: 'team/web', url: '', defaultBranch: null }] });
    expect(deploymentRow(deployment({ repoId: 2 }), two, tasks, NOW).note).toContain('team/web');
  });
});

describe('номер задачи', () => {
  it.each([['60408', 60408], ['AVA-60408', 60408], ['#12', 12], ['https://erp.example.com/record/55', 55], ['MR-x', null], ['', null], ['0', null]] as const)('%s → %s', (raw, id) => {
    expect(taskIdFrom(raw)).toBe(id);
  });
});
