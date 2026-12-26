import { describe, it, expect } from 'vitest';
import { parseMrRefs, parseTaskRefs, refsOfCommit } from '../integrations/gitlab-refs.js';
import { agentLogin } from '../integrations/gitlab.js';

/**
 * Связка GitLab → ERP: по ссылке в сообщении коммита система находит задачу,
 * а по глаголу перед ссылкой решает, двигать ли её статус. Ошибка здесь стоит
 * дорого в обе стороны: пропустим ссылку — задача не обновится; поймём лишнее —
 * закроем чужую задачу по случайному «#5» в тексте.
 */
describe('parseTaskRefs', () => {
  it('находит ссылку на запись ERP и на задачу старой доски', () => {
    const refs = parseTaskRefs('см. #59671 и TASK-190');
    expect(refs.map((r) => r.raw)).toEqual(['#59671', 'TASK-190']);
    expect(refs[0]).toMatchObject({ recordId: 59671, backlogId: null });
    expect(refs[1]).toMatchObject({ recordId: null, backlogId: 'TASK-190' });
  });

  it('номер с решёткой без слова — задача GitLab, а не запись ERP: ссылкой не считается (#357)', () => {
    expect(parseTaskRefs('feat(dev): отчёт по релизу (#332)')).toHaveLength(0);
    expect(parseTaskRefs('Правка по #59671 и #59672')).toHaveLength(0);
    expect(refsOfCommit({ title: 'test(boards): обновить дефолт (#336)', message: '' })).toHaveLength(0);
    expect(parseMrRefs({ title: 'Трекер: легенда', description: 'Задача #338, эпик #329', source_branch: 'epic/dev-tracker' })).toHaveLength(0);
  });

  it('после слова намерения номер с решёткой — ссылка, как раньше (#357)', () => {
    expect(parseTaskRefs('fixes #12')[0]).toMatchObject({ recordId: 12, resolving: true });
    expect(parseTaskRefs('refs #12')[0]).toMatchObject({ recordId: 12, resolving: false, referenceOnly: true });
    expect(parseTaskRefs('Правка (#99), закрывает #12').map((r) => r.raw)).toEqual(['#12']);
  });

  it('ключи AVA- и TASK- без слова остаются ссылкой: коммит по задаче берёт её в работу (#357)', () => {
    expect(parseTaskRefs('Правка по AVA-59671 и TASK-190')).toEqual([
      expect.objectContaining({ recordId: 59671, resolving: false, referenceOnly: false }),
      expect.objectContaining({ backlogId: 'TASK-190', resolving: false, referenceOnly: false }),
    ]);
  });

  it('простое упоминание не двигает задачу', () => {
    expect(parseTaskRefs('см. также #12')[0]?.resolving).toBe(false);
  });

  it('глагол перед ссылкой означает «сделано» — по-русски и по-английски', () => {
    for (const text of ['fixes #12', 'Closes #12', 'закрывает #12', 'починил #12', 'resolves TASK-7']) {
      expect(parseTaskRefs(text)[0]?.resolving, text).toBe(true);
    }
  });

  it('одна и та же задача не дублируется, закрытие сильнее упоминания', () => {
    const refs = parseTaskRefs('см. #12, в итоге fixes #12');
    expect(refs).toHaveLength(1);
    expect(refs[0]?.resolving).toBe(true);
  });

  it('не принимает за ссылку то, что ею не является', () => {
    expect(parseTaskRefs('цвет #fff, версия 1.2#3, я#12')).toHaveLength(0);
    expect(parseTaskRefs('без ссылок вообще')).toHaveLength(0);
  });

  it('регистр TASK- не важен, ответ нормализован', () => {
    expect(parseTaskRefs('task-42')[0]?.backlogId).toBe('TASK-42');
  });

  it('ключ AVA-<номер> — та же запись ERP, без путаницы с issue GitLab #n (#164)', () => {
    const refs = parseTaskRefs('fixes AVA-60408, см. ava-59671');
    expect(refs.map((r) => r.raw)).toEqual(['AVA-60408', 'ava-59671']);
    expect(refs[0]).toMatchObject({ recordId: 60408, backlogId: null, resolving: true });
    expect(refs[1]).toMatchObject({ recordId: 59671, resolving: false });
  });

  it('ключ в имени ветки: после номера может идти описание через дефис', () => {
    expect(parseTaskRefs('feature/AVA-60408-git-panel')[0]).toMatchObject({ recordId: 60408 });
    expect(parseTaskRefs('fix/ava-12_hotfix')[0]).toMatchObject({ recordId: 12 });
  });

  it('AVA внутри слова — не ключ', () => {
    expect(parseTaskRefs('java-17 и lava-3')).toHaveLength(0);
  });

  it('#n и AVA-n одной записи — одна ссылка', () => {
    expect(parseTaskRefs('refs #60408 / closes AVA-60408')).toEqual([
      expect.objectContaining({ recordId: 60408, resolving: true }),
    ]);
  });

  it('заголовок и тело коммита равнозначны', () => {
    const refs = refsOfCommit({ title: 'Починка входящих', message: 'Подробности\n\nfixes #59671' });
    expect(refs[0]).toMatchObject({ recordId: 59671, resolving: true });
  });

  it('все русские и английские закрывающие слова дают resolving=true (#355)', () => {
    for (const text of [
      'Fixes AVA-10', 'Closes: AVA-10', 'Resolves #10',
      'Закрывает AVA-10', 'Исправляет AVA-10', 'Чинит #10', 'Решает AVA-10',
      'Закрывает задачу AVA-10',
    ]) {
      expect(parseTaskRefs(text)[0], text).toMatchObject({ recordId: 10, resolving: true, referenceOnly: false });
    }
  });

  it('ссылочные слова (ref/refs/см./ссылка/related/see) помечаются referenceOnly=true и resolving=false (#355)', () => {
    for (const text of [
      'ref AVA-12', 'refs #12', 'ref: AVA-12',
      'см. AVA-12', 'см AVA-12', 'см. также #12',
      'ссылка AVA-12', 'ссылка на AVA-12',
      'related AVA-12', 'related to AVA-12', 'see AVA-12', 'see also AVA-12',
    ]) {
      expect(parseTaskRefs(text)[0], text).toMatchObject({ recordId: 12, resolving: false, referenceOnly: true });
    }
  });

  it('parseMrRefs различает закрывающие слова, ветку задачи, явные ссылки и простые упоминания (#355)', () => {
    // Ключ в ветке задачи → resolving = true (совместимость с #164).
    expect(parseMrRefs({
      title: 'Панель разработки AVA-100',
      description: '',
      source_branch: 'feature/AVA-100-panel',
    })).toEqual([expect.objectContaining({ recordId: 100, resolving: true })]);

    // Явное ref/см. в заголовке перебивает даже ключ в ветке.
    expect(parseMrRefs({
      title: 'ref AVA-100: подготовительный рефакторинг',
      description: '',
      source_branch: 'feature/AVA-100-prep',
    })).toEqual([expect.objectContaining({ recordId: 100, resolving: false, referenceOnly: true })]);

    // Смешанный MR: Fixes закрывает, см. и простое упоминание не двигают статус.
    const mixed = parseMrRefs({
      title: 'Fixes AVA-101',
      description: 'см. AVA-102\nссылка на AVA-103\nПросто упомянули AVA-104 в контексте',
      source_branch: 'fix/general',
    });
    expect(mixed).toEqual([
      expect.objectContaining({ recordId: 101, resolving: true }),
      expect.objectContaining({ recordId: 102, resolving: false, referenceOnly: true }),
      expect.objectContaining({ recordId: 103, resolving: false, referenceOnly: true }),
      expect.objectContaining({ recordId: 104, resolving: false, referenceOnly: false }),
    ]);

    // Если одна и та же задача указана и через см., и через Closes — закрытие сильнее.
    expect(parseMrRefs({
      title: 'см. AVA-105',
      description: 'Closes AVA-105',
      source_branch: 'chore/x',
    })).toEqual([expect.objectContaining({ recordId: 105, resolving: true })]);
  });
});

/**
 * Кто в ленте задачи подписан под работой. Коммит подписан человеком, но если
 * код писал агент — в задаче должен стоять агент, иначе выходит, что задачи
 * закрывает тот, кто их не трогал.
 */
describe('agentLogin', () => {
  it('берёт логин из строки Agent в конце сообщения', () => {
    const msg = 'fix: журнал по дате письма\n\ncloses #58779\n\nAgent: claude-dev\n';
    expect(agentLogin(msg)).toBe('claude-dev');
  });

  it('регистр не важен, ответ приведён к нижнему', () => {
    expect(agentLogin('правка\n\nagent: Dev-Bot')).toBe('dev-bot');
    expect(agentLogin('правка\n\nАгент: Claude-Audit')).toBe('claude-audit');
  });

  it('обычный коммит человека остаётся без агента', () => {
    expect(agentLogin('fix: поправил вёрстку')).toBeNull();
    expect(agentLogin('Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>')).toBeNull();
  });

  it('не принимает за логин упоминание внутри текста', () => {
    expect(agentLogin('обсудили, что agent: это идея на будущее — см. письмо')).toBeNull();
  });
});
