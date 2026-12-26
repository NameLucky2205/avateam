// Как показывать сессии: время входа и активности, число сессий (жучок №233).

/**
 * Когда: сегодняшнее — «сегодня, 14:05», остальное — с датой и годом,
 * «19.10.2026, 14:05» (правило владельца: без года только сегодняшнее).
 */
export function sessionTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return 'нет данных';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'нет данных';
  const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `сегодня, ${time}`;
  const date = d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
  return `${date}, ${time}`;
}

/** «2 сессии», «5 сессий». */
export function sessionsWord(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} сессия`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} сессии`;
  return `${n} сессий`;
}
