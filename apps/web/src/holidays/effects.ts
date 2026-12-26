import type { HolidayPreferences, HolidayTheme } from '@avateam/shared';

// Равномерно заполняем высоту уже при открытии. Положения воспроизводимы,
// чтобы смена ветра не перемешивала частицы и не сбрасывала фазу анимации.
export function particleStyles(
  width: number, height: number, effect: HolidayTheme['effect'], prefs: HolidayPreferences,
) {
  if (prefs.mode !== 'festive' || effect === 'none' || width <= 0 || height <= 0) return [];
  const count = Math.min(28, Math.max(5, Math.round(Math.sqrt(width * height) / 50))) * prefs.density;
  const speed = effect === 'confetti' ? 100 : 55;
  const distance = height + 48;
  const offset = prefs.wind * Math.min(height * .18, width * .24);
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    const depth = (n * .414214) % 1;
    const duration = distance / (speed * (.7 + depth * .65));
    // Добавляем запас с наветренной стороны, включая узкие экраны.
    const left = ((n * .618034) % 1) * (width + Math.abs(offset)) - Math.max(offset, 0);
    return {
      left: left + 'px',
      opacity: .35 + depth * .45,
      fontSize: Math.round(9 + 9 * depth) + 'px',
      animationDuration: duration + 's',
      animationDelay: -duration * ((n * .754878) % 1) + 's',
      '--wind': offset + 'px',
      '--fall': distance + 'px',
      '--spin': (i % 2 ? 1 : -1) * (effect === 'confetti' ? 560 : 70 + 80 * depth) + 'deg',
      '--sway': (i % 2 ? 1 : -1) * (6 + depth * 12) + 'px',
    };
  });
}
