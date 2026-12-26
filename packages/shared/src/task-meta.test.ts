import { describe, expect, it } from 'vitest';
import {
  normalizeTaskResults,
  normalizeTaskResultUrl,
  extractTaskTitlePrefixes,
  isTaskSeverity,
  normalizeTaskComponent,
  normalizeTaskEnvironment,
  normalizeTaskSeverity,
  severityLabel,
  severityRank,
  severityShortLabel,
  TASK_SEVERITIES,
  TASK_SEVERITY_LABELS,
  TASK_SEVERITY_RANK,
  UNSET_SEVERITY_RANK,
} from './task-meta.js';

describe('task-meta: канонические поля серьёзности, компонента и окружения (#331)', () => {
  it('определяет канонические значения P0–P3, русские подписи и ранги сортировки', () => {
    expect(TASK_SEVERITIES).toEqual(['P0', 'P1', 'P2', 'P3']);
    expect(TASK_SEVERITY_LABELS).toEqual({
      P0: 'Критичный',
      P1: 'Высокий',
      P2: 'Средний',
      P3: 'Низкий',
    });
    expect(TASK_SEVERITY_RANK).toEqual({ P0: 0, P1: 1, P2: 2, P3: 3 });
    expect(isTaskSeverity('P0')).toBe(true);
    expect(isTaskSeverity('p0')).toBe(false);
    expect(severityRank('P0')).toBe(0);
    expect(severityRank('P3')).toBe(3);
    expect(severityRank(null)).toBe(UNSET_SEVERITY_RANK);
    expect(severityLabel('P1')).toBe('P1 — Высокий');
    expect(severityShortLabel('P2')).toBe('Средний');
    expect(severityLabel(undefined)).toBe('—');
  });

  it('нормализует серьёзность, компонент и окружение', () => {
    expect(normalizeTaskSeverity('p0')).toBe('P0');
    expect(normalizeTaskSeverity(' CRIT ')).toBe('P0');
    expect(normalizeTaskSeverity('Critical')).toBe('P0');
    expect(normalizeTaskSeverity('HIGH')).toBe('P1');
    expect(normalizeTaskSeverity('major')).toBe('P1');
    expect(normalizeTaskSeverity('med')).toBe('P2');
    expect(normalizeTaskSeverity('Medium')).toBe('P2');
    expect(normalizeTaskSeverity('low')).toBe('P3');
    expect(normalizeTaskSeverity('Minor')).toBe('P3');
    expect(normalizeTaskSeverity('unknown')).toBeNull();
    expect(normalizeTaskSeverity('')).toBeNull();

    expect(normalizeTaskComponent(' API ')).toBe('api');
    expect(normalizeTaskComponent('Security')).toBe('security');
    expect(normalizeTaskComponent('  ')).toBeNull();

    expect(normalizeTaskEnvironment('PROD')).toBe('prod');
    expect(normalizeTaskEnvironment('production')).toBe('prod');
    expect(normalizeTaskEnvironment('stage')).toBe('staging');
    expect(normalizeTaskEnvironment('SaasTest')).toBe('saastest');
    expect(normalizeTaskEnvironment('')).toBeNull();
  });

  it('извлекает [SECURITY][CRIT], [QA][P1], [QA saastest][Minor] и очищает заголовок', () => {
    expect(extractTaskTitlePrefixes('[SECURITY][CRIT] XSS в профиле')).toEqual({
      severity: 'P0',
      component: 'security',
      cleanTitle: 'XSS в профиле',
      matched: true,
    });

    expect(extractTaskTitlePrefixes('[QA][P1] Сломана форма входа')).toEqual({
      severity: 'P1',
      component: 'qa',
      cleanTitle: 'Сломана форма входа',
      matched: true,
    });

    expect(extractTaskTitlePrefixes('[QA saastest][Minor] Обрезан тултип')).toEqual({
      severity: 'P3',
      component: 'qa',
      environment: 'saastest',
      cleanTitle: 'Обрезан тултип',
      matched: true,
    });
  });

  it('поддерживает все указанные компоненты, окружения, алиасы серьёзности и разделители', () => {
    expect(extractTaskTitlePrefixes('[PROD][API][CRITICAL]: Ошибка 500 при сохранении')).toEqual({
      severity: 'P0',
      component: 'api',
      environment: 'prod',
      cleanTitle: 'Ошибка 500 при сохранении',
      matched: true,
    });

    expect(extractTaskTitlePrefixes('[STAGING][WEB][MAJOR] - Прыгает верстка')).toEqual({
      severity: 'P1',
      component: 'web',
      environment: 'staging',
      cleanTitle: 'Прыгает верстка',
      matched: true,
    });

    expect(extractTaskTitlePrefixes('[DEV][DB][MEDIUM] Медленный индекс')).toEqual({
      severity: 'P2',
      component: 'db',
      environment: 'dev',
      cleanTitle: 'Медленный индекс',
      matched: true,
    });

    expect(extractTaskTitlePrefixes('[LOCAL][HELPDESK][LOW] Опечатка в подписи')).toEqual({
      severity: 'P3',
      component: 'helpdesk',
      environment: 'local',
      cleanTitle: 'Опечатка в подписи',
      matched: true,
    });

    for (const comp of ['mail', 'crm', 'wiki', 'git', 'mcp', 'calendar', 'infra', 'other']) {
      const res = extractTaskTitlePrefixes(`[${comp.toUpperCase()}][P2] Задача ${comp}`);
      expect(res).toEqual({
        severity: 'P2',
        component: comp,
        cleanTitle: `Задача ${comp}`,
        matched: true,
      });
    }
  });

  it('никогда не оставляет cleanTitle пустым, даже если заголовок состоит только из префиксов', () => {
    expect(extractTaskTitlePrefixes('[SECURITY][CRIT]')).toEqual({
      severity: 'P0',
      component: 'security',
      cleanTitle: '[SECURITY][CRIT]',
      matched: true,
    });

    expect(extractTaskTitlePrefixes('  [QA][P1]   ')).toEqual({
      severity: 'P1',
      component: 'qa',
      cleanTitle: '[QA][P1]',
      matched: true,
    });
  });

  it('не трогает заголовки без известных префиксов и останавливается на неизвестных скобках', () => {
    expect(extractTaskTitlePrefixes('Обычная задача без префиксов')).toEqual({
      cleanTitle: 'Обычная задача без префиксов',
      matched: false,
    });

    expect(extractTaskTitlePrefixes('[Клиент ООО Ромашка] Выставить счёт')).toEqual({
      cleanTitle: '[Клиент ООО Ромашка] Выставить счёт',
      matched: false,
    });

    expect(extractTaskTitlePrefixes('[QA][Клиент] Проверить загрузку')).toEqual({
      component: 'qa',
      cleanTitle: '[Клиент] Проверить загрузку',
      matched: true,
    });
  });
});

describe('результат задачи без кода (GitLab #360)', () => {
  it('ссылка: только http и https, без протокола дописывается https', () => {
    expect(normalizeTaskResultUrl(' https://figma.com/file/abc ')).toBe('https://figma.com/file/abc');
    expect(normalizeTaskResultUrl('disk.yandex.ru/i/abc')).toBe('https://disk.yandex.ru/i/abc');
    expect(normalizeTaskResultUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeTaskResultUrl('data:text/html,x')).toBeNull();
    expect(normalizeTaskResultUrl('ftp://example.com/file')).toBeNull();
    expect(normalizeTaskResultUrl('просто текст')).toBeNull();
    expect(normalizeTaskResultUrl('')).toBeNull();
    expect(normalizeTaskResultUrl(42)).toBeNull();
  });

  it('список: мусор и повторы отбрасываются, подпись ссылки по умолчанию — хост и путь', () => {
    expect(normalizeTaskResults([
      { kind: 'link', url: 'https://youtu.be/abc', title: '  Ролик   о продукте ' },
      { kind: 'link', url: 'https://youtu.be/abc', title: 'повтор' },
      { url: 'https://figma.com/file/x' },
      { kind: 'link', url: 'javascript:alert(1)', title: 'плохая' },
      { kind: 'file', attachmentId: 7, title: 'deck.pdf' },
      { kind: 'file', attachmentId: 7, title: 'повтор' },
      { kind: 'file', attachmentId: -1 },
      { kind: 'file', attachmentId: '9' },
      null, 'строка', 5,
    ])).toEqual([
      { kind: 'link', url: 'https://youtu.be/abc', title: 'Ролик о продукте' },
      { kind: 'link', url: 'https://figma.com/file/x', title: 'figma.com/file/x' },
      { kind: 'file', attachmentId: 7, title: 'deck.pdf' },
      { kind: 'file', attachmentId: 9, title: 'Файл 9' },
    ]);
    expect(normalizeTaskResults(null)).toEqual([]);
    expect(normalizeTaskResults({ url: 'https://a.ru' })).toEqual([]);
  });

  it('не больше двадцати результатов', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ kind: 'link', url: `https://example.com/${i}` }));
    expect(normalizeTaskResults(many)).toHaveLength(20);
  });
});
