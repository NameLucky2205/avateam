// Окно «Что нового»: один на приложение (стор уровня модуля).
//
// При входе спрашиваем сервер, что человек ещё не видел. Окно открывается
// само, только если сервер так решил (новинки или новая версия и не чаще раза
// в сутки, apps/api/src/changelog/model.ts); одни исправления — отметка у
// пункта «Что нового» в меню. Закрыли — отмечаем «видел» на момент asOf, чтобы
// выложенное, пока окно было открыто, не пропало. Сбой сети работе не мешает:
// окно не критично и при следующем входе покажется снова.
//
// Все версии с их составом — страница «О программе» (AboutView.vue), а не
// окно: в окне история повторяла бы то же, что уже на экране (жалоба
// владельца 21.11.2026 «Все версии никуда не ведут»).
import { computed, ref, type ComputedRef, type Ref } from 'vue';
import { api, type WhatsNewState } from '../api';

const state = ref<WhatsNewState | null>(null);
const open = ref(false);
/** Окно открылось само — следующее само откроется не раньше чем через сутки. */
let autoOpened = false;

const hasUnseen = computed(() => !!state.value && (state.value.entries.length > 0 || state.value.newReleases.length > 0));

/**
 * Забыть всё о прошлом пользователе. Стор живёт на весь модуль: без сброса
 * сотрудник, вошедший в той же вкладке после владельца, увидел бы чужую
 * отметку «есть новое» и записи «только владельцу».
 */
function reset(): void {
  state.value = null;
  open.value = false;
  autoOpened = false;
}

async function check(): Promise<void> {
  reset();
  try {
    state.value = await api.changelog.unseen();
  } catch {
    return; // окно не критично: при следующем входе спросим снова
  }
  if (state.value.autoOpen && hasUnseen.value) {
    autoOpened = true;
    open.value = true;
  }
}

/** Открыть окно из меню — когда есть невиденное; иначе меню ведёт на «О программе». */
function openFromMenu(): void {
  // autoOpened не сбрасываем: окно, открывшееся само, остаётся «показанным»,
  // даже если человек потом открыл его из меню, — иначе в тот же день оно
  // открылось бы само ещё раз.
  if (hasUnseen.value) open.value = true;
}

async function close(): Promise<void> {
  open.value = false;
  const seen = state.value;
  const shown = autoOpened;
  autoOpened = false;
  if (!seen || !hasUnseen.value) return;
  try {
    await api.changelog.markSeen(seen.asOf, shown);
    state.value = { ...seen, entries: [], newReleases: [], autoOpen: false };
  } catch {
    // Не отметилось — окно покажется при следующем входе; мешать работе незачем.
  }
}

export interface WhatsNewStore {
  state: Ref<WhatsNewState | null>;
  open: Ref<boolean>;
  hasUnseen: ComputedRef<boolean>;
  check: () => Promise<void>;
  openFromMenu: () => void;
  close: () => Promise<void>;
  /** Выход или смена пользователя. */
  reset: () => void;
}

export function useWhatsNew(): WhatsNewStore {
  return { state, open, hasUnseen, check, openFromMenu, close, reset };
}
