// Восемь тонов кружка с буквами. Сами цвета — в ui/soft-tones.ts, общие с метками.
import { SOFT_TONES } from '../soft-tones';

export const AVATAR_TONES = {
  1: SOFT_TONES.data1,
  2: SOFT_TONES.data2,
  3: SOFT_TONES.data3,
  4: SOFT_TONES.data4,
  5: SOFT_TONES.data5,
  6: SOFT_TONES.data6,
  7: SOFT_TONES.data7,
  8: SOFT_TONES.data8,
} as const;

export type AvatarTone = keyof typeof AVATAR_TONES;
