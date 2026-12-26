<script setup lang="ts">
// Рабочая область «Хроники». Лента событий из singleton-стора useChronicle();
// фильтры теперь живут в левой панели (ChronicleFilters.vue) — здесь верхних
// табов нет. ChronicleFilters рендерится в сайдбаре App, обе точки делят стор.
import { onMounted } from 'vue';
import { type ChronicleItem } from './api';
import { useChronicle } from './chronicle/use-chronicle';
import { channelMeta, initials, formatDateTime } from './records/record-detail';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { ArrowDownLeft, ArrowUpRight, GlassIcon } from '@/components/icons';

// teamId оставлен для единообразия с другими special-вью; бэк фильтрует ленту
// по видимости viewer'а, поэтому в запрос его не пробрасываем.
defineProps<{ teamId?: number | null }>();

// Мост «открыть запись» наверх (App рендерит ChronicleView и слушает событие).
const emit = defineEmits<{ (e: 'open-record', id: number): void }>();

const chronicle = useChronicle();
const { visibleItems, loading, error, total, truncated, hasActiveFilters } = chronicle;

// Человекочитаемые подписи типов действий (Planfix-стиль).
const TYPE_LABELS: Readonly<Record<string, string>> = {
  comment: 'комментарий',
  status_change: 'сменил статус',
  status_changed: 'сменил статус',
  message: 'сообщение',
  email: 'письмо',
  call: 'звонок',
  field_change: 'изменил поле',
  system: 'событие',
  data_tag: 'метка данных',
};

function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}

/** Название типа записи в именительном падеже — для записей без заголовка. */
const OBJECT_LABELS: Readonly<Record<string, string>> = {
  task: 'Задача',
  deal: 'Сделка',
  contract: 'Договор',
  contact: 'Контакт',
  project: 'Проект',
  ticket: 'Обращение',
};

/**
 * Как назвать запись в ленте.
 *
 * Безымянная запись показывалась как «Запись #58480»: номер ничего не говорит
 * о том, на что смотреть и стоит ли открывать. Называем хотя бы тип — «Сделка
 * без названия», номер оставляем рядом для поиска.
 */
function recordLabel(it: ChronicleItem): string {
  if (it.recordTitle?.trim()) return it.recordTitle;
  const kind = OBJECT_LABELS[it.objectTypeKey] ?? 'Запись';
  return `${kind} без названия · #${it.recordId}`;
}

/**
 * Что именно произошло — рядом с типом события.
 *
 * «сменил статус» и «изменил поле» в ленте выглядели одинаково у всех записей и
 * не сообщали ничего: подробности были только в карточке. Сервер теперь считает
 * их сам, а здесь остаётся назвать поля по-человечески.
 */
const FIELD_LABELS: Record<string, string> = {
  title: 'Название', tags: 'Метки', priority: 'Приоритет', dueAt: 'Срок',
  startAt: 'Старт', reminderAt: 'Напоминание', recurrence: 'Повтор',
  teamId: 'Команда', projectId: 'Проект', parentId: 'Родитель',
  counterpartyId: 'Контрагент', assignees: 'Исполнители',
};
const SYSTEM_KINDS: Record<string, string> = {
  column_move: 'перенос на доске',
  board_add: 'добавление на доску',
  board_remove: 'снятие с доски',
};

function detailsLabel(it: ChronicleItem): string {
  const raw = (it.details ?? '').trim();
  if (!raw) return '';
  if (it.type === 'field_change') {
    return raw.split(',').map((k) => FIELD_LABELS[k.trim()] ?? k.trim()).join(', ');
  }
  if (it.type === 'system') return SYSTEM_KINDS[raw] ?? raw;
  return raw;
}

function authorLabel(name: string | null): string {
  return name?.trim() || 'Система';
}

// Аккуратный сниппет: схлопываем переводы строк для чистой обрезки.
function snippet(text: string | null): string {
  if (!text) return '';
  return text.replace(/\s+/g, ' ').trim();
}

function openRecord(item: ChronicleItem): void {
  emit('open-record', item.recordId);
}

onMounted(() => {
  // init() идемпотентен: справочники грузятся один раз, лента — каждый mount.
  chronicle.setOpenRecordHandler((id) => emit('open-record', id));
  void chronicle.init();
});
</script>

<template>
  <div>
    <!-- заголовок + счётчик + обновить -->
    <div class="mb-4 flex items-center gap-3">
      <GlassIcon name="history" :size="26" />
      <h2 class="text-lg font-semibold">Хроника</h2>
      <Badge variant="secondary">{{ total }}</Badge>
      <div class="flex-1"></div>
      <Button variant="outline" size="sm" :disabled="loading" @click="chronicle.load()">
        <GlassIcon name="refresh" :size="17" :class="loading ? 'animate-spin' : ''" />
        {{ loading ? 'Загрузка…' : 'Обновить' }}
      </Button>
    </div>

    <!-- ошибка -->
    <div
      v-if="error"
      class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
    >
      {{ error }}
    </div>

    <!-- Лента обрезана лимитом. Молчать об этом нельзя: пользователь решит,
         что событий больше нет, и не сузит период. -->
    <p
      v-if="!error && truncated"
      class="mb-2 text-xs text-muted-foreground"
    >
      Показаны последние {{ visibleItems.length }} из {{ total }} — сузьте период или фильтры,
      чтобы увидеть остальные.
    </p>

    <!-- лента событий -->
    <div v-if="!error" class="rounded-card border bg-card shadow-card">
      <ul v-if="visibleItems.length" class="divide-y">
        <li
          v-for="it in visibleItems"
          :key="it.actionId"
          class="flex gap-3 px-4 py-3 transition hover:bg-row-hover"
        >
          <Avatar class="mt-0.5 size-8 shrink-0">
            <AvatarFallback class="text-[11px]">{{ initials(it.authorName) }}</AvatarFallback>
          </Avatar>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span class="text-sm font-medium text-foreground">{{ authorLabel(it.authorName) }}</span>
              <span class="text-xs text-muted-foreground">· {{ typeLabel(it.type) }}</span>
              <span
                v-if="detailsLabel(it)"
                class="truncate text-xs text-foreground/80"
                :title="detailsLabel(it)"
              >{{ detailsLabel(it) }}</span>
              <Badge
                v-if="it.channel"
                class="gap-1 border-transparent text-[10px] text-white"
                :style="{ background: channelMeta(it.channel).color }"
              >
                <ArrowDownLeft v-if="it.direction === 'in'" class="size-3" />
                <ArrowUpRight v-else-if="it.direction === 'out'" class="size-3" />
                {{ channelMeta(it.channel).label }}
              </Badge>
              <span class="flex-1"></span>
              <time class="shrink-0 text-xs text-muted-foreground">{{ formatDateTime(it.createdAt) }}</time>
            </div>
            <Button
              type="button"
              variant="link"
              size="xs"
              class="mt-0.5 h-auto max-w-full justify-start p-0 text-left text-sm font-medium"
              @click="openRecord(it)"
            ><span class="truncate">{{ recordLabel(it) }}</span></Button>
            <p v-if="snippet(it.text)" class="mt-1 line-clamp-2 whitespace-pre-wrap text-sm text-muted-foreground">
              {{ snippet(it.text) }}
            </p>
          </div>
        </li>
      </ul>
      <div v-else-if="loading" class="p-10 text-center text-sm text-muted-foreground">
        Загрузка…
      </div>
      <div
        v-else-if="hasActiveFilters"
        class="p-10 text-center text-sm text-muted-foreground"
      >
        Ничего не найдено
      </div>
      <div v-else class="p-10 text-center text-sm text-muted-foreground">
        Событий пока нет
      </div>
    </div>
  </div>
</template>
