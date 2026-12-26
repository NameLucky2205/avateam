import { describe, expect, it } from 'vitest';
import { dedupeMail, teamBoxSql } from '../crm/team-mail.js';
import { mayChangeTeamFeed } from '../email/team-feed.js';

describe('общая лента контрагента: правила', () => {
  it('рабочим считается ящик с отметкой или ящик поддержки, привязка — по подключению письма', () => {
    const sql = teamBoxSql('m');
    expect(sql).toContain('ta.id=m.imap_account_id');
    expect(sql).toContain('ta.account_id=m.account_id');
    expect(sql).toContain('(ta.team_feed OR ta.support_line)');
  });

  it('одно письмо в двух ящиках показывается один раз, свой экземпляр важнее чужого', () => {
    const rows = [
      { id: 1, rfcId: '<a@x>', fromEmail: 'C@x.ru ', mine: false },
      { id: 2, rfcId: '<a@x>', fromEmail: 'c@x.ru', mine: true },
      { id: 3, rfcId: '<b@x>', fromEmail: 'c@x.ru', mine: false },
      { id: 4, rfcId: '<b@x>', fromEmail: 'c@x.ru', mine: false },
      { id: 5, rfcId: '<b@x>', fromEmail: 'forged@evil.ru', mine: true },
    ];
    expect(dedupeMail(rows).map(r => r.id)).toEqual([2, 3, 5]);
  });

  it('письма без Message-ID не склеиваются и порядок сохраняется', () => {
    const rows = [
      { id: 1, rfcId: null, fromEmail: 'c@x.ru', mine: false },
      { id: 2, rfcId: null, fromEmail: 'c@x.ru', mine: false },
      { id: 3, rfcId: '<c@x>', fromEmail: 'c@x.ru', mine: true },
    ];
    expect(dedupeMail(rows).map(r => r.id)).toEqual([1, 2, 3]);
  });

  it('отметку меняет владелец ящика или администратор, внешний пользователь — нет', () => {
    expect(mayChangeTeamFeed({ userId: 5, role: 'member', isStaff: true }, 5)).toBe(true);
    expect(mayChangeTeamFeed({ userId: 6, role: 'member', isStaff: true }, 5)).toBe(false);
    expect(mayChangeTeamFeed({ userId: 6, role: 'admin', isStaff: true }, 5)).toBe(true);
    expect(mayChangeTeamFeed({ userId: 6, role: 'owner' }, 5)).toBe(true);
    expect(mayChangeTeamFeed({ userId: 5, role: 'member', isStaff: false }, 5)).toBe(false);
    expect(mayChangeTeamFeed({ userId: 6, role: 'admin', isStaff: false }, 5)).toBe(false);
  });
});
