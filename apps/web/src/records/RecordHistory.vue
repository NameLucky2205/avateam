<script setup lang="ts">
// Вкладка «История» карточки записи: таймлайн аудита изменений (новые сверху).
// Бэкенд: api.recordChanges(recordId) → RecordHistoryEntry[].
// Виды записей: field (поля было→стало), status (смена статуса), move (смена типа);
// assignee и merge приходят готовой строкой text.
// Значения old/new выводим как ЭКРАНИРОВАННЫЙ текст (без v-html) — защита от XSS.
import { ref, watch } from 'vue';
import { api, type RecordHistoryEntry, type RecordHistoryChange } from '../api';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { History, Pencil, ArrowRightLeft, Replace, AlertTriangle } from '@/components/icons';
import { initials, formatDateTime } from './record-detail';
import { describeChecklistChange } from './checklist-diff';
import { historyDayText, systemDayText } from './history-date';
import { t as tr } from '@/i18n';

const props = defineProps<{
  recordId: number;
  /** Растёт, когда карточка что-то поменяла: история дописывается сразу. */
  revision?: number;
  /** Ключи полей-дат (date/datetime): их значения — днём, без времени (GitLab #101). */
  dateKeys?: readonly string[];
}>();

const entries = ref<RecordHistoryEntry[]>([]);
const loading = ref(false);
const error = ref('');
let loadSeq = 0;

// Максимальная длина показываемого значения поля (длинные обрезаем).
const MAX_VALUE_LEN = 120;

const TYPE_LABELS: Readonly<Record<string, string>> = {
  contact: tr('Контакт'),
  company: tr('Компания'),
  counterparty: tr('Контрагент'),
  deal: tr('Сделка'),
  task: tr('Задача'),
  project: tr('Проект'),
  ticket: tr('Обращение'),
  contract: tr('Договор'),
  lead: tr('Лид'),
  employee: tr('Сотрудник'),
};

function typeName(key: string | null | undefined): string {
  if (!key) return '—';
  return TYPE_LABELS[key] ?? key;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : tr('Непредвиденная ошибка');
}

/** silent — без скелетона: дописываем к уже показанной истории. */
async function load(recordId: number, silent = false): Promise<void> {
  const seq = ++loadSeq;
  loading.value = !silent;
  error.value = '';
  try {
    const next = await api.recordChanges(recordId);
    if (seq !== loadSeq || recordId !== props.recordId) return;
    entries.value = next;
  } catch (e) {
    if (seq !== loadSeq || recordId !== props.recordId) return;
    error.value = message(e);
    entries.value = [];
  } finally {
    if (seq === loadSeq && recordId === props.recordId) loading.value = false;
  }
}

watch(
  () => props.recordId,
  (id) => { void load(id); },
  { immediate: true },
);
// Статус сменили или подзадачу создали, не уходя с вкладки, — а история
// оставалась «Изменений пока нет» до переключения вкладок (жучок №124).
watch(() => props.revision, () => { void load(props.recordId, true); });

// Имя автора (или «Система», если автор не задан — системное изменение).
function authorLabel(entry: RecordHistoryEntry): string {
  return entry.authorName ?? tr('Система');
}

// old/new → читаемая строка: null/'' → «—», объект → компактный JSON,
// строка/число — как есть; длинные значения обрезаем многоточием.
function displayValue(value: unknown): string {
  if (value == null) return '—';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? '—' : truncate(trimmed);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return truncate(String(value));
  }
  try {
    return truncate(JSON.stringify(value));
  } catch {
    return truncate(String(value));
  }
}

function truncate(text: string): string {
  return text.length > MAX_VALUE_LEN ? `${text.slice(0, MAX_VALUE_LEN)}…` : text;
}

/*
 * Служебные поля в истории — по-человечески.
 *
 * История показывала «recurrence: — → {"freq":"daily"}» и время напоминания в
 * UTC: понять, что именно поменялось, можно было только зная внутренние ключи.
 */
const SERVICE_LABELS: Record<string, string> = {
  reminderAt: tr('Напоминание'),
  recurrence: tr('Повтор'),
  dueAt: tr('Срок'),
  startAt: tr('Старт'),
  title: tr('Название'),
  priority: tr('Приоритет'),
  tags: tr('Теги'),
  checklist: tr('Чек-лист'),
  _dev: tr('Задача раздела «Разработка»'),
};

/** Колонки записи, чья подпись в истории не зависит от того, что прислал сервер. */
const SYSTEM_KEY_LABELS: Record<string, string> = { startAt: tr('Старт'), dueAt: tr('Срок') };

const RECURRENCE_LABELS: Record<string, string> = {
  daily: tr('Ежедневно'),
  weekly: tr('Еженедельно'),
  monthly: tr('Ежемесячно'),
  yearly: tr('Ежегодно'),
};

/*
 * Подпись поля: человеческое имя из метамодели, иначе наше, иначе сам ключ.
 *
 * Сервер подставляет в label сам ключ, когда поля с таким именем в метамодели
 * нет, — поэтому «label есть» ещё не значит «подпись человеческая».
 */
function changeLabel(change: RecordHistoryChange): string {
  // «Старт» записи — колонка, а не поле метамодели. Сервер до #131 подписывал
  // её «Начало», а у договора есть своё поле «Начало»: старые записи истории
  // тоже должны читаться как «Старт».
  const system = SYSTEM_KEY_LABELS[change.key];
  if (system) return system;
  const fromMeta = change.label && change.label !== change.key ? change.label : null;
  if (fromMeta) return fromMeta;
  const known = SERVICE_LABELS[change.key];
  if (known) return known;
  // Ключи импорта и аудита (_backlogId, _auditZones) — служебные: так и пишем,
  // чтобы строка не читалась как поле, которое кто-то завёл руками.
  return change.key.startsWith('_') ? tr('Служебное поле {v0}', { v0: change.key }) : change.key;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** Значение изменения с оглядкой на ключ: даты — местным временем, повтор — словом. */
function changeValue(change: RecordHistoryChange, value: unknown): string {
  if (value == null || value === '') return '—';
  if (change.key === 'recurrence' && typeof value === 'object') {
    const freq = (value as { freq?: unknown }).freq;
    return typeof freq === 'string' ? RECURRENCE_LABELS[freq] ?? freq : displayValue(value);
  }
  const day = systemDayText(change.key, value)
    ?? historyDayText(value, props.dateKeys?.includes(change.key) ?? false);
  if (day) return day;
  if (typeof value === 'string' && ISO_DATE_RE.test(value)) {
    const t = Date.parse(value);
    if (!Number.isNaN(t)) return formatDateTime(value);
  }
  if (Array.isArray(value)) return truncate(value.map(itemText).join(', ')) || '—';
  return displayValue(value);
}

/** Элемент списка в значении поля: у объекта — его текст или имя, а не «[object Object]». */
function itemText(item: unknown): string {
  if (item && typeof item === 'object') {
    const o = item as Record<string, unknown>;
    const label = o.text ?? o.name ?? o.title;
    return typeof label === 'string' ? label : JSON.stringify(item);
  }
  return String(item);
}

/** Чек-лист показываем изменениями пунктов, а не двумя массивами (жучок №178). */
function checklistLines(change: RecordHistoryChange): string[] {
  return change.key === 'checklist' ? describeChecklistChange(change.old, change.new) : [];
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <!-- загрузка -->
    <div v-if="loading" class="flex flex-col gap-4">
      <div v-for="n in 4" :key="n" class="flex gap-3">
        <div class="size-8 shrink-0 animate-pulse rounded-full bg-skeleton"></div>
        <div class="min-w-0 flex-1 space-y-2">
          <div class="h-3.5 w-1/3 animate-pulse rounded bg-skeleton"></div>
          <div class="h-3 w-2/3 animate-pulse rounded bg-skeleton"></div>
        </div>
      </div>
    </div>

    <!-- ошибка -->
    <div
      v-else-if="error"
      class="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      <AlertTriangle class="mt-0.5 size-4 shrink-0" />
      <span>{{ error }}</span>
    </div>

    <!-- пусто -->
    <div v-else-if="!entries.length" class="grid place-items-center px-6 py-14 text-center">
      <div class="max-w-xs">
        <span class="mx-auto mb-3 grid size-14 place-items-center rounded-2xl bg-muted text-muted-foreground">
          <History class="size-7" />
        </span>
        <p class="text-sm font-medium text-foreground">{{ tr('Изменений пока нет') }}</p>
        <p class="mt-1 text-xs text-muted-foreground"> {{ tr('Здесь появится история правок полей, статусов и перемещений записи.') }} </p>
      </div>
    </div>

    <!-- таймлайн (новые сверху) -->
    <ol v-else class="flex flex-col gap-5">
      <li v-for="entry in entries" :key="entry.id" class="flex gap-3">
        <!-- аватар автора (или «С» для системы) -->
        <Avatar class="size-8 shrink-0">
          <AvatarFallback class="text-[11px]">
            {{ entry.authorName ? initials(entry.authorName) : tr('С') }}
          </AvatarFallback>
        </Avatar>

        <div class="min-w-0 flex-1">
          <!-- автор + время -->
          <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span class="text-sm font-medium">{{ authorLabel(entry) }}</span>
            <span class="text-xs text-muted-foreground">{{ formatDateTime(entry.createdAt) }}</span>
          </div>

          <!-- описание по kind -->
          <!-- field: «Изменены поля» + строки «label: old → new» -->
          <div v-if="entry.kind === 'field'" class="mt-1.5 flex flex-col gap-1.5">
            <div class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Pencil class="size-3.5" /> {{ tr('Изменены поля') }} </div>
            <ul class="flex flex-col gap-1.5 rounded-md border bg-muted/30 px-3 py-2">
              <li
                v-for="(change, ci) in (entry.changes ?? [])"
                :key="`${entry.id}-${ci}`"
                class="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-sm"
              >
                <template v-if="checklistLines(change).length">
                  <span class="font-medium text-foreground">{{ changeLabel(change) }}:</span>
                  <span class="text-foreground">{{ checklistLines(change).join('; ') }}</span>
                </template>
                <template v-else>
                <span class="font-medium text-foreground">{{ changeLabel(change) }}:</span>
                <span class="text-muted-foreground line-through decoration-muted-foreground/60">
                  {{ changeValue(change, change.old) }}
                </span>
                <ArrowRightLeft class="size-3 shrink-0 text-muted-foreground" />
                <span class="font-medium text-foreground">{{ changeValue(change, change.new) }}</span>
                <span v-if="change.note" class="text-xs text-muted-foreground">({{ change.note }})</span>
                </template>
              </li>
            </ul>
          </div>

          <!-- status: «Статус: from → to» бейджами -->
          <div v-else-if="entry.kind === 'status'" class="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm">
            <span class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <ArrowRightLeft class="size-3.5" /> {{ tr('Статус') }} </span>
            <Badge variant="outline" class="font-normal text-muted-foreground line-through">
              {{ entry.fromName || '—' }}
            </Badge>
            <ArrowRightLeft class="size-3 shrink-0 text-muted-foreground" />
            <Badge variant="secondary" class="font-medium">{{ entry.toName || '—' }}</Badge>
          </div>

          <!-- move: «Тип изменён: fromTypeKey → toTypeKey» -->
          <div v-else-if="entry.kind === 'move'" class="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm">
            <span class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <Replace class="size-3.5" /> {{ tr('Тип изменён') }} </span>
            <Badge variant="outline" class="font-normal text-muted-foreground line-through">
              {{ typeName(entry.fromTypeKey) }}
            </Badge>
            <ArrowRightLeft class="size-3 shrink-0 text-muted-foreground" />
            <Badge variant="secondary" class="font-medium">{{ typeName(entry.toTypeKey) }}</Badge>
          </div>

          <!-- assignee, merge: готовая строка с сервера («присоединил запись #12 «…»») -->
          <p v-else-if="entry.text" class="mt-1.5 text-sm text-foreground">{{ entry.text }}</p>
        </div>
      </li>
    </ol>
  </div>
</template>
