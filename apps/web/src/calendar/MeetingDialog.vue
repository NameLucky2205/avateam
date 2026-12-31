<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { currentUser } from '../auth';
import { req } from '../http';
import RecordRefPicker from '../records/RecordRefPicker.vue';
// Диалог создания/редактирования встречи календаря.
// При meeting=null (или source≠'meeting') — режим создания (api.calendar.createMeeting).
// При переданной встрече source='meeting' — режим редактирования
// (api.calendar.updateMeeting) с кнопкой «Удалить» (api.calendar.deleteMeeting).
// Поля: название, начало (дата+время), конец (дата+время, опц.), «весь день»
// (скрывает время), место (опц.). Валидация на границе, тосты, emit saved + закрытие.
// Иммутабельные обновления формы, чистый TS без any.
import { computed, reactive, ref, watch } from 'vue';
import { zonedParts, zonedTimeToInstant } from '@avateam/shared';
import { api, type CalendarEvent, type CalendarEventInput, type CalendarInvitationDraft, type CalendarSuggestion, type MeetingRepeat } from '../api';
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import {
  CalendarPlus, CalendarClock, MapPin, Loader2, Save, Trash2, Download, Send, ClipboardPaste, Check,
} from '@/components/icons';
import type { CalendarInviteCandidate } from '../api';
import { calendarCivilDate, combineMeetingDate, exclusiveAllDayEnd, invitationFields, localDateParts, meetingEndFields } from './calendar-layout';
import { calendarTimeZone, loadCalendarTimeZone } from './calendar-timezone';
import { t } from '@/i18n';

const props = defineProps<{
  open: boolean;
  meeting?: CalendarEvent | null;
  /** День, по которому кликнули в сетке: с него начинается новая встреча. */
  day?: Date | null;
  suggestion?: CalendarSuggestion | null;
  prefill?: CalendarInvitationDraft | null;
  pasteOnOpen?: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:open', v: boolean): void;
  (e: 'saved'): void;
  (e: 'open-record', id: number): void;
}>();

// ── состояние формы (плоский reactive, обновляем поля точечно) ──
interface MeetingForm {
  title: string;
  startDate: string;   // YYYY-MM-DD
  startTime: string;   // HH:MM
  endDate: string;     // YYYY-MM-DD (опц.)
  endTime: string;     // HH:MM (опц.)
  allDay: boolean;
  location: string;
}

const form = reactive<MeetingForm>({
  title: '',
  startDate: '',
  startTime: '',
  endDate: '',
  endTime: '',
  allDay: false,
  location: '',
});

const busy = ref(false);     // выполняется create/update
const deleting = ref(false); // выполняется delete
const pasteOpen = ref(false);
const invitationText = ref('');
const parsing = ref(false);
const parseError = ref('');
const parsed = ref(false);
const parsedPlatform = ref('');
const parsedInvitation = ref<CalendarInvitationDraft | null>(null);
const invitationSource = computed(() => parsedInvitation.value ?? props.prefill ?? props.suggestion);
const timezoneLoading = ref(false);
const timezoneError = ref('');
const timezoneReady = ref(false);
let formGeneration = 0;

// id редактируемой встречи (число из 'meeting:N'); null → режим создания.
const editId = computed<number | null>(() => {
  const m = props.meeting;
  if (!m || m.source !== 'meeting') return null;
  const raw = m.id.split(':')[1];
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isInteger(n) ? n : null;
});

const isEdit = computed<boolean>(() => editId.value !== null);
const NO_REPEAT = '__none__';
const frequency = ref<MeetingRepeat['frequency'] | ''>('');
const repeatCount = ref(4);
const repeat = computed<MeetingRepeat | undefined>(() => !isEdit.value && !props.suggestion && frequency.value
  ? { frequency: frequency.value, count: repeatCount.value } : undefined);
const staffMeeting = computed(() => currentUser.value?.isStaff === true);
const crmOpen = ref(false);
const linkedType = ref('deal');
const linkedId = ref<number | null>(null);
const linkedDirty = ref(false);
const participantIds = ref<number[]>([]);
const participantsDirty = ref(false);
const participants = ref<Array<{ id: number; name: string; response: string }>>([]);
const participantsError = ref('');
const participantsLoading = ref(false);
const serverCanEdit = ref(true);
const readOnlyMeeting = computed(() => props.meeting?.canEdit === false || !serverCanEdit.value);
const readOnlyField = (key: 'location' | 'allDay') => props.meeting?.readOnlyFields?.includes(key) ?? false;
const responseLabels: Record<string, string> = { pending: t('Ожидает ответа'), accepted: t('Принял'), declined: t('Отклонил'), tentative: t('Под вопросом') };
type ContactInput = NonNullable<CalendarEventInput['contacts']>[number];
type Guest = ContactInput & { title: string };
const contacts = ref<Guest[]>([]);
const contactsDirty = ref(false);
const agenda = ref('');
const reminder = ref<number | ''>('');
const originalAgenda = ref('');
const originalReminder = ref<number | ''>('');
const outcome = ref('');
const outcomeVersion = ref<string | null>(null);
let outcomeOperation: string | undefined;
const nextContact = ref('');
const crmLoaded = ref(false);
const canPublish = computed(() => isEdit.value && linkedType.value === 'deal' && linkedId.value != null && !readOnlyMeeting.value);
const reminderValid = computed(() => form.allDay || reminder.value === '' ||
  (Number.isInteger(reminder.value) && reminder.value >= 1 && reminder.value <= 10080));

function selectLink(id: number | null) {
  linkedId.value = id;
  linkedDirty.value = true;
  outcome.value = ''; nextContact.value = '';
}

async function addContact(id: number | null) {
  if (id == null || participantsLoading.value || contacts.value.some(row => row.id === id)) return;
  const generation = formGeneration;
  participantsLoading.value = true;
  participantsError.value = '';
  try {
    const record = await api.record(id);
    if (generation !== formGeneration) return;
    if (record.objectTypeKey !== 'contact') throw new Error(t('Выберите контакт'));
    contacts.value.push({ id, title: record.title, response: 'pending' });
    contactsDirty.value = true;
  } catch (error) {
    if (generation === formGeneration) participantsError.value = error instanceof Error ? error.message : t('Не удалось добавить контакт');
  } finally { if (generation === formGeneration) participantsLoading.value = false; }
}

async function openCrm() {
  if (!staffMeeting.value) return;
  crmOpen.value = !crmOpen.value;
  if (!crmOpen.value || crmLoaded.value || participantsLoading.value) return;
  const generation = formGeneration;
  participantsError.value = '';
  participantsLoading.value = true;
  try {
    if (editId.value != null) {
      const result = await req<{
        participants: Array<{ id: number; name: string; response: string }>; canEdit: boolean;
        outcomeVersion: string | null;
        contacts?: Guest[]; agenda?: string | null; reminderMinutes?: number | null;
      }>(`/api/calendar/events/${editId.value}/participants`);
      if (generation !== formGeneration) return;
      participants.value = result.participants; serverCanEdit.value = result.canEdit;
      outcomeVersion.value = result.outcomeVersion ?? null;
      participantIds.value = result.participants.map(participant => participant.id);
      contacts.value = result.contacts ?? [];
      originalAgenda.value = agenda.value = result.agenda ?? '';
      originalReminder.value = reminder.value = result.reminderMinutes ?? '';
    }
    if (!readOnlyMeeting.value) {
      const [people, linked] = await Promise.all([
        api.calendar.inviteCandidates(), linkedId.value ? api.record(linkedId.value) : null,
      ]);
      if (generation !== formGeneration) return;
      candidates.value = people;
      if (linked) linkedType.value = linked.objectTypeKey;
    }
    crmLoaded.value = true;
  } catch (error) {
    if (generation === formGeneration) participantsError.value = error instanceof Error ? error.message : t('Не удалось загрузить участников');
  } finally { if (generation === formGeneration) participantsLoading.value = false; }
}
function selectParticipant(id: number, selected: boolean) {
  participantsDirty.value = true;
  participantIds.value = selected ? [...new Set([...participantIds.value, id])] : participantIds.value.filter(value => value !== id);
}
async function respond(response: 'accepted' | 'declined' | 'tentative') {
  if (editId.value == null || participantsLoading.value) return;
  participantsLoading.value = true; participantsError.value = '';
  try {
    const result = await req<{ participants: Array<{ id: number; name: string; response: string }> }>(`/api/calendar/events/${editId.value}/response`, { method: 'POST', body: JSON.stringify({ response }) });
    participants.value = result.participants; emit('saved');
  } catch (error) { participantsError.value = error instanceof Error ? error.message : t('Не удалось сохранить ответ'); }
  finally { participantsLoading.value = false; }
}


// ── файл встречи (.ics) и приглашения сотрудникам ──
const downloading = ref(false);
const inviteOpen = ref(false);
const candidates = ref<CalendarInviteCandidate[]>([]);
const candidatesLoading = ref(false);
const candidatesError = ref('');
const selectedIds = ref<number[]>([]);
const inviteNote = ref('');
const inviting = ref(false);
const inviteInfo = ref('');

/** Скачать .ics: запрос авторизованный, файл отдаём через временный blob-URL. */
async function downloadIcs(): Promise<void> {
  const id = editId.value;
  if (id == null || downloading.value) return;
  downloading.value = true;
  try {
    const text = await api.calendar.ics(id);
    const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(form.title || t('встреча')).replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-')}.ics`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось получить файл встречи'));
  } finally {
    downloading.value = false;
  }
}

async function loadCandidates(): Promise<void> {
  if (candidatesLoading.value) return;
  candidatesLoading.value = true;
  candidatesError.value = '';
  try {
    candidates.value = await api.calendar.inviteCandidates();
  } catch (e) {
    candidates.value = [];
    candidatesError.value = e instanceof Error ? e.message : t('Не удалось загрузить список сотрудников');
  } finally {
    candidatesLoading.value = false;
  }
}

async function sendInvites(): Promise<void> {
  const id = editId.value;
  if (id == null || inviting.value || !selectedIds.value.length) return;
  inviting.value = true;
  inviteInfo.value = '';
  try {
    const res = await api.calendar.sendInvites(id, {
      userIds: [...selectedIds.value],
      ...(inviteNote.value.trim() ? { note: inviteNote.value.trim() } : {}),
    });
    if (res.sent.length) toast.success(t('Приглашение отправлено: {v0}', { v0: res.sent.length }));
    if (res.failed.length) {
      inviteInfo.value = t('Не доставлено: {v0}', { v0: res.failed.map((f) => f.email).join(', ') });
      toast.error(t('Не удалось отправить: {v0}', { v0: res.failed.length }), { description: res.failed[0]?.error });
    } else {
      selectedIds.value = [];
      inviteNote.value = '';
      inviteOpen.value = false;
    }
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось отправить приглашения'));
  } finally {
    inviting.value = false;
  }
}

// Список сотрудников подтягиваем при первом раскрытии панели приглашений.
watch(inviteOpen, (open) => { if (open && !candidates.value.length && !candidatesLoading.value) void loadCandidates(); });
const dialogTitle = computed<string>(() => (isEdit.value ? t('Редактировать встречу') : t('Новая встреча')));
const submitLabel = computed(() => isEdit.value ? t('Сохранить') : repeat.value ? t('Создать серию') : t('Создать встречу'));

async function parseInvitation(): Promise<void> {
  if (parsing.value || !invitationText.value.trim()) return;
  parsing.value = true;
  parseError.value = '';
  try {
    const draft = await api.calendar.parseInvitation(invitationText.value.trim());
    Object.assign(form, invitationFields(draft, props.day, calendarTimeZone.value));
    parsedPlatform.value = draft.platformName ?? '';
    parsedInvitation.value = draft;
    parsed.value = true;
  } catch (e) {
    parseError.value = e instanceof Error ? e.message : t('Не удалось разобрать приглашение. Проверьте текст и повторите.');
  } finally {
    parsing.value = false;
  }
}

watch(invitationText, () => { parsed.value = false; parseError.value = ''; });

// ── предзаполнение при открытии / смене встречи ──
function prefillCreate(): void {
  const now = zonedParts(new Date(), calendarTimeZone.value);
  /*
   * Дата берётся с выбранного дня, время — округляется к ближайшему получасу.
   *
   * Раньше день клика игнорировался: двойной клик по 15-му открывал встречу на
   * сегодня, и её ничего не стоило создать не на тот день.
   */
  const base = props.day ?? calendarCivilDate(new Date(), calendarTimeZone.value);
  const rounded = zonedTimeToInstant(calendarTimeZone.value, base.getFullYear(), base.getMonth() + 1, base.getDate(), now.hour, now.minute < 30 ? 30 : 60);
  const end = new Date(rounded.getTime() + 60 * 60 * 1000);
  const s = localDateParts(rounded, calendarTimeZone.value);
  const e = localDateParts(end, calendarTimeZone.value);
  form.title = '';
  form.startDate = s.date;
  form.startTime = s.time;
  form.endDate = e.date;
  form.endTime = e.time;
  form.allDay = false;
  form.location = '';
}

function prefillEdit(meeting: CalendarEvent): void {
  const start = new Date(meeting.startAt);
  const s = localDateParts(Number.isNaN(start.getTime()) ? new Date() : start, calendarTimeZone.value);
  form.title = meeting.title;
  form.startDate = s.date;
  form.startTime = s.time;
  form.allDay = meeting.allDay;
  form.location = meeting.location ?? '';
  if (meeting.endAt) {
    const end = new Date(meeting.endAt);
    if (!Number.isNaN(end.getTime())) {
      const e = meetingEndFields(end, meeting.allDay, calendarTimeZone.value);
      form.endDate = e.date;
      form.endTime = e.time;
      return;
    }
  }
  form.endDate = meeting.allDay ? s.date : '';
  form.endTime = '';
}

async function initializeForm(open: boolean): Promise<void> {
    const generation = ++formGeneration;
    if (!open) return;
    timezoneReady.value = false;
    timezoneLoading.value = true;
    timezoneError.value = '';
    try {
      await loadCalendarTimeZone();
    } catch (e) {
      if (generation === formGeneration) timezoneError.value = e instanceof Error ? e.message : t('Не удалось загрузить часовой пояс. Повторите загрузку.');
      return;
    } finally {
      if (generation === formGeneration) timezoneLoading.value = false;
    }
    if (generation !== formGeneration || !props.open) return;
    timezoneReady.value = true;
    pasteOpen.value = props.pasteOnOpen ?? false;
    invitationText.value = '';
    parseError.value = '';
    parsed.value = false;
    parsedPlatform.value = '';
    parsedInvitation.value = null;
    frequency.value = '';
    repeatCount.value = 4;
    crmOpen.value = false;
    linkedType.value = 'deal';
    linkedId.value = props.meeting?.recordId ?? props.suggestion?.recordId ?? null;
    contacts.value = []; contactsDirty.value = false; crmLoaded.value = false; participantsLoading.value = false;
    originalAgenda.value = agenda.value = ''; originalReminder.value = reminder.value = '';
    outcome.value = ''; nextContact.value = ''; candidates.value = []; candidatesError.value = ''; candidatesLoading.value = false;
    outcomeVersion.value = null; outcomeOperation = undefined;
    linkedDirty.value = false; participantsDirty.value = false; participantIds.value = []; participants.value = [];
    participantsError.value = ''; serverCanEdit.value = props.meeting?.canEdit !== false;
    inviteOpen.value = false;
    selectedIds.value = [];
    inviteNote.value = '';
    inviteInfo.value = '';
    if (props.meeting && props.meeting.source === 'meeting') prefillEdit(props.meeting);
    else if (props.prefill || props.suggestion) {
      const draft = props.prefill ?? props.suggestion!;
      Object.assign(form, invitationFields(draft, props.day, calendarTimeZone.value));
      parsedPlatform.value = draft.platformName ?? '';
    } else prefillCreate();
}
watch(
  () => [props.open, props.meeting?.id, props.day?.getTime(), props.suggestion?.id, props.prefill, props.pasteOnOpen] as const,
  ([open]) => { void initializeForm(open); },
  { immediate: true },
);

// ── валидация на границе ──
const titleValid = computed<boolean>(() => form.title.trim().length > 0);
const startDate = computed<Date | null>(() => combineMeetingDate(form.startDate, form.startTime, form.allDay, calendarTimeZone.value));
const endDate = computed<Date | null>(() => {
  if (!form.endDate.trim()) return null;
  return combineMeetingDate(form.endDate, form.endTime, form.allDay, calendarTimeZone.value);
});
const startValid = computed<boolean>(() => startDate.value !== null);
const sameDay = computed(() => form.allDay && form.endDate === form.startDate);
const storedEnd = computed(() => {
  if (!form.allDay || !endDate.value) return endDate.value;
  return sameDay.value ? null : exclusiveAllDayEnd(endDate.value, calendarTimeZone.value);
});
const endValid = computed(() => !form.endDate.trim() ? form.allDay || !form.endTime.trim()
  : endDate.value !== null && (sameDay.value || storedEnd.value !== null));
// Нулевая длительность не принимается API: форма объясняет это до сохранения.
const rangeValid = computed<boolean>(() => {
  const s = startDate.value;
  const e = endDate.value;
  if (!s || !e) return true;
  // «Весь день» с концом в тот же день — однодневная встреча, а не нулевая длительность (GitLab #130).
  if (form.allDay && e.getTime() === s.getTime()) return true;
  return e.getTime() > s.getTime();
});
const canSubmit = computed<boolean>(
  () => !readOnlyMeeting.value && timezoneReady.value && titleValid.value && startValid.value && endValid.value && rangeValid.value && !busy.value && !deleting.value && !parsing.value
    && (!invitationText.value.trim() || parsed.value)
    && (!staffMeeting.value || (!participantsLoading.value && reminderValid.value && (!nextContact.value || !!outcome.value.trim()))),
);

function close(): void {
  emit('update:open', false);
}

function onOpenChange(v: boolean): void {
  if (busy.value || deleting.value || parsing.value) return;
  emit('update:open', v);
}

function buildInput(): CalendarEventInput | null {
  const start = startDate.value;
  if (!start) return null;
  const basic: CalendarEventInput = {
    title: form.title.trim(),
    startAt: start.toISOString(),
    endAt: storedEnd.value?.toISOString() ?? null,
    allDay: form.allDay,
    ...(!readOnlyField('location') && (isEdit.value || form.location.trim()) ? { location: form.location.trim() || null } : {}),
  };
  if (!staffMeeting.value) return basic;
  if (canPublish.value && outcome.value.trim()) outcomeOperation ??= crypto.randomUUID();
  return {
    ...basic,
    ...(linkedDirty.value || (!isEdit.value && linkedId.value != null) ? { recordId: linkedId.value } : {}),
    ...(agenda.value !== originalAgenda.value ? { agenda: agenda.value.trim() || null } : {}),
    ...((form.allDay ? '' : reminder.value) !== originalReminder.value
      ? { reminderMinutes: form.allDay || reminder.value === '' ? null : reminder.value } : {}),
    ...(contactsDirty.value ? { contacts: contacts.value.map(({ id, response }) => ({ id, response })) } : {}),
    ...(canPublish.value && outcome.value.trim() && linkedId.value != null
      ? { outcome: {
        dealId: linkedId.value, text: outcome.value.trim(), version: outcomeVersion.value,
        operationId: outcomeOperation,
        ...(nextContact.value ? { nextContactDate: nextContact.value } : {}),
      } } : {}),
    ...(participantsDirty.value ? { participantIds: [...participantIds.value] } : {}),
  };
}

async function submit(): Promise<void> {
  if (!canSubmit.value) return;
  const input = buildInput();
  if (!input) return;
  busy.value = true;
  try {
    const id = editId.value;
    if (id !== null) {
      await api.calendar.updateMeeting(id, input);
      toast.success(t('Встреча обновлена'));
    } else if (props.suggestion) {
      await api.calendar.acceptSuggestion(props.suggestion.id, input);
      toast.success(t('Встреча добавлена в календарь'));
    } else {
      const series = repeat.value;
      await api.calendar.createMeeting(series ? { ...input, repeat: series } : input);
      toast.success(series ? t('Серия встреч создана') : t('Встреча создана'));
    }
    emit('saved');
    close();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить встречу'));
  } finally {
    busy.value = false;
  }
}

/*
 * Удаление спрашивает подтверждение.
 *
 * Кнопка «Удалить» стояла рядом с «Сохранить» и срабатывала сразу: встреча
 * исчезала без вопроса и без возможности вернуть — отменить это нечем.
 */
async function remove(): Promise<void> {
  const id = editId.value;
  if (id === null || deleting.value || busy.value) return;
  const name = form.title.trim() || t('встречу');
  if (!(await confirmAction(t('Удалить «{v0}»?', { v0: name }), {'effect': t('Встреча будет удалена из календаря.'), 'scope': t('Выбранная встреча.'), 'undo': t('Восстановления нет; при необходимости создайте встречу заново.')}))) return;
  deleting.value = true;
  try {
    await api.calendar.deleteMeeting(id);
    toast.success(t('Встреча удалена'));
    emit('saved');
    close();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить встречу'));
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="onOpenChange">
    <DialogContent class="max-h-[90dvh] overflow-y-auto sm:max-w-lg" :description="dialogTitle">
      <DialogHeader>
        <DialogTitle class="flex items-center gap-2">
          <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <CalendarClock v-if="isEdit" class="size-4" />
            <CalendarPlus v-else class="size-4" />
          </span>
          {{ dialogTitle }}
        </DialogTitle>
        <DialogDescription>
          {{ isEdit ? t('Измените детали встречи или удалите её.') : t('Запланируйте встречу — она появится в вашем календаре.') }}
        </DialogDescription>
      </DialogHeader>

      <p v-if="timezoneLoading" class="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 class="size-3.5 animate-spin" /> {{ t('Загружаем часовой пояс…') }}</p>
      <Banner v-else-if="timezoneError" tone="danger">
        {{ timezoneError }}
        <template #actions>
          <Button
            type="button"
            variant="outline"
            size="xs"
            class="h-6 border-current/30 bg-transparent px-2 text-current hover:border-current/50 hover:bg-current/10"
            @click="initializeForm(true)"
          >{{ t('Повторить') }}</Button>
        </template>
      </Banner>
      <p v-else class="text-xs text-muted-foreground" data-meeting-timezone>{{ t('Часовой пояс:') }} {{ calendarTimeZone }}</p>
      <p v-if="timezoneReady && invitationSource?.fromIcs" class="text-xs leading-relaxed text-muted-foreground" data-invitation-time-source> {{ t('Дата и время взяты из приглашения') }}<span v-if="invitationSource.sourceTimeZone"> ({{ invitationSource.sourceTimeZone }})</span>{{ t('. Показаны в вашем часовом поясе (') }}{{ calendarTimeZone }}).
      </p>

      <fieldset v-if="timezoneReady" :disabled="readOnlyMeeting" class="grid gap-4 py-1">
        <div v-if="!isEdit" class="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class="h-auto w-full justify-start gap-2 rounded px-1 py-0.5 text-left text-xs font-medium [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :aria-expanded="pasteOpen"
            aria-controls="meeting-invitation-import"
            @click="pasteOpen = !pasteOpen"
          >
            <ClipboardPaste class="size-3.5 text-muted-foreground" /> {{ pasteOpen ? t('Ссылка или текст приглашения') : t('Добавить из ссылки или приглашения') }}
          </Button>
          <p v-if="invitationText.trim() && !parsed && !parsing" class="text-xs text-muted-foreground">{{ t('Нажмите «Заполнить поля» или очистите текст приглашения.') }}</p>
          <div v-if="pasteOpen" id="meeting-invitation-import" class="space-y-2">
            <Label for="md-invitation" class="sr-only">{{ t('Ссылка или текст приглашения') }}</Label>
            <textarea id="md-invitation" v-model="invitationText" class="min-h-24 w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-xs shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50" :placeholder="t('Вставьте ссылку Телемоста, Zoom или текст приглашения с датой и временем')" :disabled="parsing || busy" maxlength="32000"></textarea>
            <div class="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="xs" class="[&_svg:not(.v5b-glass-icon)]:size-3.5" :disabled="!invitationText.trim() || parsing || busy" @click="parseInvitation"><Loader2 v-if="parsing" class="size-3.5 animate-spin" /><ClipboardPaste v-else class="size-3.5" /> {{ t('Заполнить поля') }}</Button>
              <span v-if="parsed" class="flex items-center gap-1 text-xs text-muted-foreground"><Check class="size-3 text-primary" /> {{ parsedPlatform || t('Данные заполнены') }}</span>
            </div>
            <p v-if="parseError" class="text-xs text-destructive" role="alert">{{ parseError }}</p>
            <p v-else-if="parsed && !form.allDay && !form.startTime" class="text-xs text-status-warning-fg" role="status">{{ t('В приглашении нет времени. Укажите дату и время встречи ниже.') }}</p>
          </div>
        </div>
        <div v-if="suggestion" class="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {{ suggestion.source === 'mail' ? t('Из письма') : suggestion.source === 'comment' ? t('Из комментария') : t('Из задачи') }}: {{ suggestion.sourceTitle }}
          <p v-if="!suggestion.startAt && !form.allDay" class="mt-1 text-status-warning-fg">{{ t('Проверьте название, укажите дату и время.') }}</p>
        </div>
        <!-- Название -->
        <div class="space-y-1.5">
          <Label for="md-title" class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Название') }} </Label>
          <Input id="md-title" v-model="form.title" :placeholder="t('Например: Созвон с клиентом')" />
          <p v-if="form.title.length > 0 && !titleValid" class="text-xs text-destructive"> {{ t('Название обязательно.') }} </p>
        </div>

        <!-- Весь день -->
        <label class="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border px-3 py-2.5 transition-colors hover:bg-row-hover">
          <Checkbox
            :model-value="form.allDay"
            :disabled="readOnlyField('allDay')"
            @update:model-value="form.allDay = $event === true"
          />
          <span class="text-sm">{{ t('Весь день') }}</span>
        </label>

        <!-- Начало -->
        <div class="space-y-1.5">
          <Label class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Начало') }}</Label>
          <div class="grid gap-3" :class="form.allDay ? '' : 'sm:grid-cols-2'">
            <Input v-model="form.startDate" type="date" :aria-label="t('Дата начала')" />
            <Input v-if="!form.allDay" v-model="form.startTime" type="time" :aria-label="t('Время начала')" />
          </div>
          <p v-if="!startValid && form.startDate.length > 0" class="text-xs text-destructive">
            {{ !form.allDay && !form.startTime ? t('Укажите время начала встречи.') : t('Укажите корректную дату и время начала.') }}
          </p>
        </div>

        <!-- Конец (опционально) -->
        <div class="space-y-1.5">
          <Label class="text-xs font-semibold uppercase tracking-wide text-muted-foreground"> {{ t('Конец') }} <span class="font-normal normal-case text-muted-foreground/70">{{ form.allDay ? t('(включительно)') : t('(необязательно)') }}</span>
          </Label>
          <div class="grid gap-3" :class="form.allDay ? '' : 'sm:grid-cols-2'">
            <Input v-model="form.endDate" type="date" :aria-label="t('Дата окончания')" />
            <Input v-if="!form.allDay" v-model="form.endTime" type="time" :aria-label="t('Время окончания')" />
          </div>
          <p v-if="!rangeValid" class="text-xs text-destructive">
            {{ form.allDay ? t('Дата окончания не может быть раньше начала.') : t('Окончание должно быть позже начала.') }}
          </p>
          <p v-else-if="!endValid" class="text-xs text-destructive">
            {{ form.allDay ? t('Проверьте дату окончания.') : t('Укажите дату и время окончания или очистите оба поля.') }}
          </p>
          <p v-else-if="form.allDay" class="text-xs text-muted-foreground">{{ t('Для одного дня укажите дату начала или оставьте конец пустым.') }}</p>
        </div>

        <div v-if="!isEdit && !suggestion" class="space-y-1.5">
          <div class="grid gap-3 sm:grid-cols-2">
            <div class="space-y-1 text-xs font-medium">
              <span>{{ t('Повтор') }}</span>
              <Select
                :model-value="frequency || NO_REPEAT"
                :disabled="busy"
                @update:model-value="(v) => { frequency = v === NO_REPEAT || v == null ? '' : (String(v) as MeetingRepeat['frequency']); }"
              >
                <SelectTrigger id="md-repeat" :aria-label="t('Повтор')">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem :value="NO_REPEAT">{{ t('Не повторять') }}</SelectItem>
                  <SelectItem value="daily">{{ t('Ежедневно') }}</SelectItem>
                  <SelectItem value="weekly">{{ t('Еженедельно') }}</SelectItem>
                  <SelectItem value="monthly">{{ t('Ежемесячно') }}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div v-if="frequency" class="space-y-1 text-xs font-medium">
              <span>{{ t('Всего встреч') }}</span>
              <Select
                :model-value="String(repeatCount)"
                :disabled="busy"
                @update:model-value="(v) => { if (v != null) repeatCount = Number(v); }"
              >
                <SelectTrigger id="md-repeat-count" :aria-label="t('Всего встреч')">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="n in 11" :key="n" :value="String(n + 1)">{{ n + 1 }}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <p v-if="frequency" class="text-xs text-muted-foreground"> {{ t('В число встреч входит первая. Каждую можно изменить или удалить отдельно.') }} <template v-if="frequency === 'monthly'">{{ t('Если такой даты в месяце нет, встреча пройдёт в последний день месяца.') }}</template>
            <template v-if="staffMeeting && participantIds.length">{{ t('Участники получат отдельное уведомление о каждой встрече.') }}</template>
          </p>
        </div>

        <!-- Место -->
        <div class="space-y-1.5">
          <Label for="md-location" class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <MapPin class="size-3.5" /> {{ t('Место или ссылка') }} <span class="font-normal normal-case text-muted-foreground/70">{{ t('(необязательно)') }}</span>
          </Label>
          <Input id="md-location" v-model="form.location" :disabled="readOnlyField('location')" :placeholder="t('Адрес, ссылка или переговорная')" />
        </div>
      </fieldset>
      <section v-if="staffMeeting" class="space-y-2 rounded-lg border border-border p-3">
        <Button type="button" size="sm" variant="outline" :aria-expanded="crmOpen" @click="openCrm">{{ crmOpen ? t('Скрыть участников и связь') : t('Участники, ответы и связь с CRM') }}</Button>
        <template v-if="crmOpen">
          <p v-if="participantsLoading" role="status" class="text-xs">{{ t('Загружаем участников…') }}</p>
          <p v-if="participantsError" role="alert" class="text-xs text-destructive">{{ participantsError }}</p>
          <template v-if="crmLoaded && readOnlyMeeting">
            <p v-if="agenda" class="whitespace-pre-wrap break-words text-sm">{{ agenda }}</p>
            <p v-if="reminder && !form.allDay" class="text-xs">{{ t('Напоминание за') }} {{ reminder }} {{ t('мин.') }}</p>
            <p v-for="guest in contacts" :key="guest.id" class="text-xs">{{ guest.title }} · {{ responseLabels[guest.response] }}</p>
          </template>
          <fieldset v-if="crmLoaded && !readOnlyMeeting" :disabled="busy || participantsLoading" class="min-w-0 space-y-2">
            <label class="block text-xs">{{ t('Повестка') }} <textarea id="md-agenda" v-model="agenda" maxlength="4000" rows="2" class="mt-1 w-full resize-y rounded border border-input bg-background p-2 text-sm" />
            </label>
            <label v-if="!form.allDay" class="block text-xs">{{ t('Напомнить за столько минут до начала') }} <input id="md-reminder" v-model.number="reminder" type="number" min="1" max="10080" step="1" :placeholder="t('Без напоминания')"
                class="mt-1 h-9 w-full rounded border border-input bg-background px-2 text-sm" />
            </label>
            <p v-if="!reminderValid" class="text-xs text-destructive" role="alert">{{ t('Укажите от 1 до 10 080 минут или очистите поле.') }}</p>
            <p v-else-if="form.allDay" class="text-xs text-muted-foreground">{{ t('Для напоминания задайте время начала.') }}</p>
            <p v-else-if="reminder" class="text-xs text-muted-foreground">{{ t('Напоминание получат организатор и сотрудники, которые не отказались от встречи.') }}</p>
            <div class="space-y-1 text-xs">
              <span>{{ t('Связать с записью') }}</span>
              <Select
                :model-value="linkedType"
                :disabled="busy || participantsLoading"
                @update:model-value="(v) => { if (v != null) { linkedType = String(v); selectLink(null); } }"
              >
                <SelectTrigger id="md-link-type" class="h-8" :aria-label="t('Связать с записью')">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="deal">{{ t('Сделка') }}</SelectItem>
                  <SelectItem value="counterparty">{{ t('Контрагент') }}</SelectItem>
                  <SelectItem value="contact">{{ t('Контакт') }}</SelectItem>
                  <SelectItem value="task">{{ t('Задача') }}</SelectItem>
                  <SelectItem value="contract">{{ t('Договор') }}</SelectItem>
                  <SelectItem value="project">{{ t('Проект') }}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <RecordRefPicker :key="linkedType" :object-type-key="linkedType" :value="linkedId" @pick="selectLink" @open="emit('open-record', $event)" />
            <div v-if="canPublish" class="space-y-2 rounded-md bg-muted/40 p-2">
              <label class="block text-xs">{{ t('Добавить итог встречи в ленту сделки №') }}{{ linkedId }}
                <textarea id="md-outcome" v-model="outcome" rows="2" maxlength="4000" :placeholder="t('Оставьте пустым, чтобы ничего не публиковать')"
                  class="mt-1 w-full resize-y rounded border border-input bg-background p-2 text-sm" />
              </label>
              <p class="text-xs text-muted-foreground">{{ t('При сохранении итог увидят все, кому доступна сделка.') }}</p>
              <label class="block text-xs">{{ t('Новая дата следующего касания') }} <input id="md-next-contact" v-model="nextContact" type="date" class="mt-1 h-9 w-full rounded border border-input bg-background px-2 text-sm" />
              </label>
              <p v-if="nextContact && !outcome.trim()" class="text-xs text-destructive">{{ t('Для изменения даты укажите итог встречи.') }}</p>
            </div>
            <p class="pt-2 text-xs font-medium">{{ t('Контакты клиента') }}</p>
            <p class="text-xs text-muted-foreground">{{ t('Ответ отмечает организатор. Контактам не отправляются письма и уведомления.') }}</p>
            <div v-for="guest in contacts" :key="guest.id" class="flex flex-wrap items-center gap-2 text-xs">
              <span class="min-w-0 flex-1 break-words">{{ guest.title }}</span>
              <Select
                :model-value="guest.response"
                :disabled="busy || participantsLoading"
                @update:model-value="(v) => { if (v != null) { guest.response = String(v) as ContactInput['response']; contactsDirty = true; } }"
              >
                <SelectTrigger class="h-8 w-auto min-w-36" :aria-label="t('Ответ контакта ') + guest.title">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="(label, code) in responseLabels" :key="code" :value="code">{{ label }}</SelectItem>
                </SelectContent>
              </Select>
              <Button
                type="button"
                variant="destructive-soft"
                size="xs"
                :aria-label="t('Убрать контакт ') + guest.title"
                @click="contacts = contacts.filter(item => item.id !== guest.id); contactsDirty = true"
              >{{ t('Убрать') }}</Button>
            </div>
            <RecordRefPicker v-if="contacts.length < 50" object-type-key="contact" :value="null" @pick="addContact" @open="emit('open-record', $event)" />
            <p class="pt-2 text-xs font-medium">{{ t('Участники встречи') }}</p>
            <label v-for="candidate in candidates.filter(person => person.id !== currentUser?.id)" :key="candidate.id" class="flex items-center gap-2 text-xs">
              <input type="checkbox" :checked="participantIds.includes(candidate.id)" @change="selectParticipant(candidate.id, ($event.target as HTMLInputElement).checked)" /> {{ candidate.name }}
            </label>
            <p class="text-xs text-muted-foreground">{{ t('При сохранении участники получат внутреннее приглашение. Письма отправляются отдельной кнопкой.') }}</p>
          </fieldset>
          <div v-for="participant in participants" :key="participant.id" class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>{{ participant.name }} · {{ responseLabels[participant.response] || participant.response }}</span>
            <ButtonGroup v-if="participant.id === currentUser?.id" :aria-label="t('Ответ на приглашение')">
              <Button type="button" size="sm" variant="outline" :selected="participant.response === 'accepted'" :disabled="participantsLoading" @click="respond('accepted')">{{ t('Принять') }}</Button>
              <Button type="button" size="sm" variant="outline" :selected="participant.response === 'tentative'" :disabled="participantsLoading" @click="respond('tentative')">{{ t('Под вопросом') }}</Button>
              <Button type="button" size="sm" variant="outline" :selected="participant.response === 'declined'" :disabled="participantsLoading" @click="respond('declined')">{{ t('Отклонить') }}</Button>
            </ButtonGroup>
          </div>
        </template>
      </section>

      <!-- файл встречи и приглашения (только для сохранённой встречи) -->
      <div v-if="isEdit && !readOnlyMeeting" class="space-y-2 rounded-lg border border-border bg-muted/30 p-2.5">
        <div class="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" :disabled="downloading" @click="downloadIcs">
            <Loader2 v-if="downloading" class="size-4 animate-spin" />
            <Download v-else class="size-4" /> {{ t('Скачать .ics') }} </Button>
          <Button v-if="staffMeeting" type="button" variant="outline" size="sm" :selected="inviteOpen" :aria-expanded="inviteOpen" @click="inviteOpen = !inviteOpen">
            <Send class="size-4" /> {{ t('Пригласить сотрудников') }} </Button>
        </div>

        <div v-if="staffMeeting && inviteOpen" class="space-y-2 border-t pt-2">
          <p v-if="candidatesLoading" class="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <Loader2 class="size-3.5 animate-spin" /> {{ t('Загружаем сотрудников…') }} </p>
          <Banner v-else-if="candidatesError" tone="danger" class="px-2.5 py-2 text-xs">
            {{ candidatesError }}
            <template #actions>
              <Button
                type="button"
                variant="outline"
                size="xs"
                class="h-6 border-current/30 bg-transparent px-2 text-current hover:border-current/50 hover:bg-current/10"
                @click="loadCandidates"
              >{{ t('Повторить') }}</Button>
            </template>
          </Banner>
          <div v-else-if="candidates.length" class="max-h-40 space-y-1 overflow-y-auto pr-1">
            <label
              v-for="c in candidates" :key="c.id"
              class="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-muted"
            >
              <input type="checkbox" :value="c.id" v-model="selectedIds" class="size-3.5" />
              <span class="min-w-0 flex-1 truncate">{{ c.name }}</span>
              <span class="shrink-0 text-xs text-muted-foreground">{{ c.email }}</span>
            </label>
          </div>
          <p v-else class="text-xs text-muted-foreground"> {{ t('Нет сотрудников с адресами почты. Заполните e-mail в Админ → Пользователи.') }} </p>
          <Input v-model="inviteNote" :placeholder="t('Комментарий к приглашению (необязательно)')" class="h-8 text-sm" />
          <div class="flex items-center justify-end gap-2">
            <span v-if="inviteInfo" class="mr-auto text-xs text-muted-foreground">{{ inviteInfo }}</span>
            <Button type="button" variant="default" size="sm" :disabled="!selectedIds.length || inviting" @click="sendInvites">
              <Loader2 v-if="inviting" class="size-4 animate-spin" />
              <Send v-else class="size-4" /> {{ t('Отправить приглашение') }} </Button>
          </div>
        </div>
      </div>

      <DialogFooter class="sm:justify-between">
        <Button
          v-if="isEdit && !readOnlyMeeting"
          type="button"
          variant="destructive-soft"
          size="default"
          :disabled="busy || deleting"
          @click="remove"
        >
          <Loader2 v-if="deleting" class="size-4 animate-spin" />
          <Trash2 v-else class="size-4" /> {{ t('Удалить') }} </Button>
        <span v-else></span>

        <div class="flex items-center gap-2">
          <Button type="button" variant="outline" size="default" :disabled="busy || deleting || parsing" @click="close">{{ t('Отмена') }}</Button>
          <Button type="button" variant="default" size="default" :disabled="!canSubmit" @click="submit">
            <Loader2 v-if="busy" class="size-4 animate-spin" />
            <Save v-else class="size-4" />
            {{ submitLabel }}
          </Button>
        </div>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
