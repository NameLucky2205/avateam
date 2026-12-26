import { describe, expect, it } from 'vitest';
import { ticketHandlerRefusal } from './rights.js';

describe('ticketHandlerRefusal — кто вправе отвечать клиенту и менять статус обращения', () => {
  const anna = { id: 7, name: 'Анна Смирнова' };

  it('без исполнителя — любой сотрудник (обращение в общей очереди)', () => {
    expect(ticketHandlerRefusal([], { userId: 9, role: 'member' })).toBeNull();
  });

  it('исполнитель — может', () => {
    expect(ticketHandlerRefusal([anna], { userId: 7, role: 'member' })).toBeNull();
  });

  it('любой из назначенных исполнителей может вести обращение независимо от порядка (#91)', () => {
    const boris = { id: 8, name: 'Борис' };
    const actor = { userId: boris.id, role: 'member' as const };
    expect(ticketHandlerRefusal([anna, boris], actor)).toBeNull();
    expect(ticketHandlerRefusal([boris, anna], actor)).toBeNull();
  });

  it('владелец и администратор проходят проверку назначения', () => {
    expect(ticketHandlerRefusal([anna], { userId: 1, role: 'owner' })).toBeNull();
    expect(ticketHandlerRefusal([anna], { userId: 2, role: 'admin' })).toBeNull();
  });

  it('другой сотрудник — отказ с именем того, кто ведёт', () => {
    expect(ticketHandlerRefusal([anna, { id: 8, name: 'Борис' }], { userId: 9, role: 'member' }))
      .toBe('Обращение ведёт Анна Смирнова, Борис — попросите передать его вам');
  });
});
