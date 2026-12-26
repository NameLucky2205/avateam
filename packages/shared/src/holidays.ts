import { z } from 'zod';

export const HOLIDAY_THEME_LIMIT = 64;

// Один знак может состоять из нескольких кодовых точек (флаг, цвет кожи, составные эмодзи).
const pictogram = /^(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)$/u;
export const holidayIconSchema = z.string().refine(
  (value) => value.length <= 32 && pictogram.test(value),
  'Выберите один эмодзи',
);

export const holidayPreferencesSchema = z.object({
  mode: z.enum(['festive', 'quiet', 'off']),
  density: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  wind: z.union([z.literal(-2), z.literal(-1), z.literal(0), z.literal(1), z.literal(2)]),
  drifts: z.boolean(),
  shake: z.boolean(),
  badge: z.union([z.literal(''), holidayIconSchema]),
  loader: z.enum(['plain', 'symbol', 'orange', 'snowflake', 'bauble']),
  progress: z.enum(['plain', 'candy', 'snow', 'accent']),
}).strict();

const day = z.string().date('Укажите существующую дату').refine((value) => !value.startsWith('0000-'), 'Проверьте год');

export const holidayThemeSchema = z.object({
  id: z.string().uuid().toLowerCase(),
  title: z.string().trim().min(1, 'Введите название праздника').max(80, 'Сократите название до 80 символов')
    .regex(/^[^\p{Cc}\p{Cs}]*$/u, 'Уберите из названия управляющие символы'),
  icon: holidayIconSchema,
  color: z.string().regex(/^#[0-9a-f]{6}$/i, 'Выберите цвет'),
  startDate: day,
  endDate: day,
  enabled: z.boolean(),
  effect: z.enum(['snow', 'petals', 'confetti', 'stars', 'symbol', 'none']),
  defaults: holidayPreferencesSchema,
}).strict().refine((theme) => theme.startDate <= theme.endDate, {
  path: ['endDate'], message: 'Дата окончания должна быть не раньше начала праздника',
});

export type HolidayTheme = z.infer<typeof holidayThemeSchema>;
export type HolidayPreferences = z.infer<typeof holidayPreferencesSchema>;

export interface HolidayState {
  today: string;
  timeZone: string;
  active: HolidayTheme | null;
  /** Пока сотрудник не изменил оформление, действуют настройки праздника. */
  preferences: HolidayPreferences | null;
  /** Окно для этого праздника уже закрывали, настройки сохранены или нет активной темы. */
  welcomeSeen: boolean;
  /** Только личные изменения. Пустая строка снимает значок, отсутствие ключа оставляет общий. */
  badges: Record<string, string>;
  canManage: boolean;
  themes: HolidayTheme[];
  revision: number;
}
