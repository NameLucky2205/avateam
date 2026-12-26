import { describe, expect, it } from 'vitest';
import { withoutEmoji } from './plain-text.js';

describe('текст без эмодзи', () => {
  it.each([
    ['Релиз версии 3.2.0  ✅', 'Релиз версии 3.2.0'],
    ['🚀 Запуск 🔥 пилота', 'Запуск пилота'],
    ['Разработка (ver. 2.0.0) ▶️', 'Разработка (ver. 2.0.0)'],
    ['Команда 👩‍💻 и флаг 🇷🇺', 'Команда и флаг'],
    ['🙀', ''],
  ])('%s', (from, to) => expect(withoutEmoji(from)).toBe(to));

  it('обычный текст, переносы строк, стрелки и знаки марки не трогает', () => {
    expect(withoutEmoji(' Спринт №5 → прод, AVA™  ')).toBe('Спринт №5 → прод, AVA™');
    expect(withoutEmoji('Первая цель 🎯\nвторая')).toBe('Первая цель\nвторая');
  });
});
