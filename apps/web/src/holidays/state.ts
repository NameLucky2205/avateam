import { computed, ref, shallowRef, watch, type Ref } from 'vue';
import type { HolidayPreferences, HolidayState, HolidayTheme } from '@avateam/shared';
import { req } from '../http';
import { t } from '@/i18n';

export const holidayState = shallowRef<HolidayState | null>(null);
export const holidayError = ref('');
export const holidaySaving = ref(false);
export const holidayDialogOpen = ref(false);
export const activeHoliday = computed(() => holidayState.value?.active ?? null);
export const myHoliday = computed(() => holidayState.value?.preferences ?? activeHoliday.value?.defaults);
export const decorations = computed(() => {
  const theme = activeHoliday.value;
  const preferences = myHoliday.value;
  return theme && preferences && preferences.mode !== 'off' ? { theme, preferences } : null;
});

export function holidayBadge(id: number | null): string {
  const state = holidayState.value;
  if (!id || !state?.active || !decorations.value) return '';
  const defaults = state.active.defaults;
  return state.badges[id] ?? (defaults.mode === 'off' ? '' : defaults.badge);
}

// При импорте из Planfix authorId мог принадлежать владельцу аккаунта.
export function authorBadge(action: { authorId: number | null; direction: string | null; payload: Record<string, unknown> | null }) {
  return action.direction === 'in' || (action.payload && Object.hasOwn(action.payload, '_planfix'))
    ? '' : holidayBadge(action.authorId);
}

let generation = 0;
let reading = false;
let loadedAt = 0;

export async function refreshHolidays(): Promise<void> {
  if (reading || holidaySaving.value) return;
  const request = generation;
  reading = true;
  try {
    const next = await req<HolidayState>('/api/holidays');
    if (request === generation) apply(next);
  } catch (error) {
    if (request === generation) {
      holidayError.value = error instanceof Error ? error.message : t('Не удалось загрузить праздники');
    }
  } finally {
    if (request === generation) reading = false;
  }
}

function apply(next: HolidayState) {
  if (next.active?.id !== activeHoliday.value?.id) holidayDialogOpen.value = false;
  holidayState.value = next;
  loadedAt = Date.now();
  holidayError.value = '';
}

async function save(path: string, data: unknown): Promise<void> {
  if (holidaySaving.value) throw new Error(t('Дождитесь сохранения'));
  // Предыдущий GET может вернуться уже после успешного PUT или смены пользователя.
  const request = ++generation;
  reading = false;
  holidaySaving.value = true;
  try {
    const next = await req<HolidayState>(path, { method: 'PUT', body: JSON.stringify(data) });
    if (request === generation) apply(next);
  } finally {
    if (request === generation) holidaySaving.value = false;
  }
}

export function saveCalendar(themes: HolidayTheme[], revision: number) {
  return save('/api/holidays', { themes, revision });
}

export function savePersonal(themeId: string, preferences: HolidayPreferences | null) {
  return save('/api/holidays/me', { themeId, preferences });
}

export function useHolidayCalendar(staffId: Ref<number | null>): void {
  watch(staffId, (id, _, cleanup) => {
    if (id == null) return;
    void refreshHolidays();
    const update = () => {
      if (document.hidden) return;
      const state = holidayState.value;
      // Полночь организации может не совпадать с полуночью устройства.
      const today = state && new Intl.DateTimeFormat('sv-SE', { timeZone: state.timeZone }).format(new Date());
      if (state?.active && today && today > state.active.endDate) {
        // Убираем просроченный эффект даже без сети. Черновики администратора остаются открыты.
        holidayState.value = { ...state, active: null, preferences: null, badges: {} };
        holidayDialogOpen.value = false;
      }
      if (!state || today !== state.today || Date.now() - loadedAt >= 300_000) void refreshHolidays();
    };
    const timer = window.setInterval(update, 60_000);
    document.addEventListener('visibilitychange', update);
    cleanup(() => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
      generation++;
      reading = false;
      holidayState.value = null;
      holidaySaving.value = false;
      holidayDialogOpen.value = false;
      holidayError.value = '';
    });
  }, { immediate: true });
}
