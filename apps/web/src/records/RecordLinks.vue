<script setup lang="ts">
// Секция «Связи» карточки записи: список зависимостей + добавление новой связи.
// Бэкенд: api.recordLinks / api.addLink / api.deleteLink. Обновления иммутабельны.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { api, type RecordLink, type RecordLinkKind, type SearchHit } from '../api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import { ArrowDownLeft, ArrowUpRight, Link2, Plus, Trash2, X } from '@/components/icons';
import { t as tr } from '@/i18n';

const props = defineProps<{
  recordId: number;
  /** Растёт, когда карточка что-то поменяла: подзадачу, связь, родителя. */
  revision?: number;
}>();

const emit = defineEmits<{
  /** Связь добавлена или удалена отсюда: карточка обновляет свой счётчик и список. */
  (e: 'changed', links: RecordLink[]): void;
  /** Переход к связанной записи по клику на её название. */
  (e: 'open-record', id: number): void;
}>();

// ── метаданные видов связи (подпись + цвет бейджа) ──
interface KindMeta { label: string; cls: string }
const KIND_META: Record<RecordLinkKind, KindMeta> = {
  rel: { label: tr('Связана'), cls: 'border-[var(--tone-neutral-border)] bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-fg)]' },
  depends: { label: tr('Зависит от'), cls: 'border-status-info-border bg-status-info-bg text-status-info-fg' },
  blocks: { label: tr('Блокирует'), cls: 'border-status-danger-border bg-status-danger-bg text-status-danger-fg' },
  duplicate: { label: tr('Дубль'), cls: 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-fg)]' },
};
/** Вид, которого форма ещё не знает, не должен ронять список: показываем его как «Связана». */
function kindMeta(kind: string): KindMeta {
  return KIND_META[kind as RecordLinkKind] ?? KIND_META.rel;
}
/**
 * Подпись связи со стороны этой записи. У входящей связи смысл обратный:
 * «A блокирует B» в карточке B — «Заблокирована», а не «Блокирует».
 * Слова те же, что в карточке задачи раздела «Разработка».
 */
function linkLabel(link: RecordLink): string {
  if (link.derivedAs) return link.derivedAs;
  if (link.dir === 'in') {
    if (link.kind === 'blocks') return tr('Заблокирована');
    if (link.kind === 'depends') return tr('Блокирует');
    if (link.kind === 'duplicate') return tr('Есть дубль');
  }
  return kindMeta(link.kind).label;
}
const KIND_OPTIONS: { value: Exclude<RecordLinkKind, 'duplicate'>; label: string }[] = [
  { value: 'rel', label: tr('Связана') },
  { value: 'depends', label: tr('Зависит от') },
  { value: 'blocks', label: tr('Блокирует') },
];

// ── состояние ──
const allLinks = ref<RecordLink[]>([]);

/*
 * Связи, которых нет в блоках карточки выше.
 *
 * Над списком карточка уже показывает контрагента, проект, родителя и блок
 * «Подзадачи · N» — а список повторял их производными строками: подзадачи
 * выходили дважды (жучок №128). Входящие «проект»/«контрагент» (задачи этого
 * проекта, сделки этого контрагента) выше нигде не видны — их оставляем.
 */
function shownAbove(link: RecordLink): boolean {
  if (link.derivedAs === 'подзадача' || link.derivedAs === 'родитель') return true;
  return link.dir === 'out' && (link.derivedAs === 'проект' || link.derivedAs === 'контрагент');
}
const links = computed<RecordLink[]>(() => allLinks.value.filter((l) => !shownAbove(l)));
const loading = ref(false);

// форма добавления
const newKind = ref<Exclude<RecordLinkKind, 'duplicate'>>('depends');
const query = ref('');
const results = ref<SearchHit[]>([]);
const searching = ref(false);
const target = ref<SearchHit | null>(null);
const saving = ref(false);

// id уже связанных записей — чтобы не предлагать дубликаты/себя
const linkedIds = computed<Set<number>>(() => {
  const s = new Set<number>([props.recordId]);
  for (const l of allLinks.value) s.add(l.otherId);
  return s;
});

let loadSeq = 0;
async function loadLinks(): Promise<void> {
  const targetId = props.recordId;
  const seq = ++loadSeq;
  loading.value = true;
  try {
    const next = await api.recordLinks(targetId);
    if (seq !== loadSeq || targetId !== props.recordId) return;
    allLinks.value = next;
  } catch (e) {
    if (seq !== loadSeq || targetId !== props.recordId) return;
    toast.error((e as Error).message);
  } finally {
    if (seq === loadSeq && targetId === props.recordId) loading.value = false;
  }
}

// поиск цели связи (debounce); исключаем уже связанные и саму запись
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let searchSeq = 0;
function onQueryInput(): void {
  target.value = null;
  if (searchTimer != null) { clearTimeout(searchTimer); searchTimer = null; }
  searchSeq++;
  const q = query.value.trim();
  if (q.length < 2) { results.value = []; searching.value = false; return; }
  searching.value = true;
  searchTimer = setTimeout(() => { searchTimer = null; void runSearch(q); }, 250);
}

async function runSearch(q: string): Promise<void> {
  const targetId = props.recordId;
  const seq = ++searchSeq;
  try {
    const hits = await api.search(q);
    if (seq !== searchSeq || targetId !== props.recordId) return;
    results.value = hits.filter((h) => !linkedIds.value.has(h.id)).slice(0, 8);
  } catch (e) {
    if (seq !== searchSeq || targetId !== props.recordId) return;
    toast.error((e as Error).message);
    results.value = [];
  } finally {
    if (seq === searchSeq && targetId === props.recordId) searching.value = false;
  }
}

function pickTarget(hit: SearchHit): void {
  if (searchTimer != null) { clearTimeout(searchTimer); searchTimer = null; }
  searchSeq++;
  searching.value = false;
  target.value = hit;
  query.value = hit.title || `#${hit.id}`;
  results.value = [];
}

function clearTarget(): void {
  if (searchTimer != null) { clearTimeout(searchTimer); searchTimer = null; }
  searchSeq++;
  searching.value = false;
  target.value = null;
  query.value = '';
  results.value = [];
}

async function addLink(): Promise<void> {
  const t = target.value;
  if (!t) { toast.error(tr('Выберите запись для связи')); return; }
  const targetId = props.recordId;
  saving.value = true;
  try {
    const next = await api.addLink(targetId, t.id, newKind.value);
    if (targetId !== props.recordId) return;
    allLinks.value = next;
    emit('changed', allLinks.value);
    clearTarget();
    toast.success(tr('Связь добавлена'));
  } catch (e) {
    if (targetId === props.recordId) toast.error((e as Error).message);
  } finally {
    if (targetId === props.recordId) saving.value = false;
  }
}

async function removeLink(link: RecordLink): Promise<void> {
  const targetId = props.recordId;
  const title = link.otherTitle || `#${link.otherId}`;
  const ok = await confirmAction(tr('Удалить связь с «{v0}»?', { v0: title }), {
    effect: tr('Связь «{v0}» между этой записью и «{v1}» будет удалена.', { v0: linkLabel(link), v1: title }),
    scope: tr('Только сама связь. Обе записи останутся без изменений.'),
    undo: tr('Связь можно добавить повторно через форму ниже.'),
  }, { confirmLabel: tr('Удалить'), destructive: true });
  if (!ok || targetId !== props.recordId) return;
  try {
    const returned = await api.deleteLink(link.id);
    if (targetId !== props.recordId) return;
    // DELETE /api/links/:id без ?recordId возвращает связи записи-источника (fromId);
    // при удалении входящей связи (dir === 'in' / fromId !== targetId) перечитываем связи текущей записи (#749).
    let next: RecordLink[];
    if (link.dir === 'in' || link.fromId !== targetId) {
      try {
        next = await api.recordLinks(targetId);
      } catch {
        next = allLinks.value.filter((l) => l.id !== link.id);
      }
    } else {
      next = returned;
    }
    if (targetId !== props.recordId) return;
    allLinks.value = next;
    emit('changed', allLinks.value);
    toast.success(tr('Связь удалена'));
  } catch (e) {
    if (targetId === props.recordId) toast.error((e as Error).message);
  }
}

watch(() => props.recordId, () => { saving.value = false; clearTarget(); void loadLinks(); }, { immediate: true });
onBeforeUnmount(() => {
  if (searchTimer != null) { clearTimeout(searchTimer); searchTimer = null; }
  loadSeq++;
  searchSeq++;
});
// Подзадачу создали, статус сменили — список перечитываем сразу, а не после
// переключения вкладок (жучок №124).
watch(() => props.revision, () => { void loadLinks(); });
</script>

<template>
  <div class="flex flex-col gap-5">
    <!-- ── Список связей ── -->
    <div class="flex flex-col gap-2">
      <div
        v-for="link in links" :key="link.id"
        class="group flex items-center gap-3 rounded-md border px-3 py-2"
      >
        <!-- направление: out — эта запись источник, in — цель -->
        <span
          class="grid size-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"
          :title="link.dir === 'out' ? tr('Исходящая связь') : tr('Входящая связь')"
        >
          <ArrowUpRight v-if="link.dir === 'out'" class="size-4" />
          <ArrowDownLeft v-else class="size-4" />
        </span>

        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <!-- Производная связь (контрагент, проект, родитель) подписывается
                 своим словом: она держится полем записи, а не record_links. -->
            <Badge
              variant="outline"
              class="font-normal"
              data-test="link-kind"
              :class="link.derivedAs ? 'border-primary/30 text-primary' : kindMeta(link.kind).cls"
            >
              {{ linkLabel(link) }}
            </Badge>
            <Button
              type="button"
              variant="link"
              size="xs"
              class="h-auto min-w-0 max-w-full justify-start p-0 text-left text-sm font-medium text-foreground hover:text-primary"
              data-test="link-open"
              @click="emit('open-record', link.otherId)"
            ><span class="truncate">{{ link.otherTitle || `#${link.otherId}` }}</span></Button>
          </div>
          <div class="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
            <span>#{{ link.otherId }}</span>
            <Badge variant="secondary" class="px-1.5 py-0 font-normal">{{ link.otherTypeName || link.otherTypeKey }}</Badge>
            <span v-if="link.otherStatusName">· {{ link.otherStatusName }}</span>
          </div>
        </div>

        <!-- Производную связь отсюда не убрать: она меняется в полях записи. -->
        <Button
          v-if="!link.derivedAs"
          type="button"
          variant="ghost"
          size="icon-xs"
          class="shrink-0 text-muted-foreground opacity-60 hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)] hover:opacity-100"
          :title="tr('Удалить связь')"
          :aria-label="tr('Удалить связь')"
          data-test="link-remove"
          @click="removeLink(link)"
        >
          <Trash2 class="size-4" />
        </Button>
      </div>

      <div v-if="!links.length && !loading" class="flex flex-col items-center gap-2 py-8 text-center text-sm text-muted-foreground">
        <Link2 class="size-6 opacity-40" />
        <span>{{ tr('Связей пока нет') }}</span>
      </div>
      <div v-else-if="loading" class="py-8 text-center text-sm text-muted-foreground">{{ tr('загрузка…') }}</div>
    </div>

    <!-- ── Добавление связи ── -->
    <div class="flex flex-col gap-2 rounded-lg border p-4">
      <span class="text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ tr('Добавить связь') }}</span>

      <div class="flex flex-wrap items-start gap-2">
        <!-- вид связи -->
        <Select :model-value="newKind" @update:model-value="(v) => { if (typeof v === 'string') newKind = v as Exclude<RecordLinkKind, 'duplicate'> }">
          <SelectTrigger class="h-9 w-36 shrink-0"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem v-for="o in KIND_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</SelectItem>
          </SelectContent>
        </Select>

        <!-- поиск целевой записи -->
        <div class="relative min-w-0 flex-1">
          <div class="flex items-center gap-1.5">
            <Input
              v-model="query"
              :placeholder="tr('Найти запись по названию…')"
              class="h-9"
              @input="onQueryInput"
            />
            <Button
              v-if="target || query"
              type="button"
              variant="outline"
              size="icon"
              class="size-9 shrink-0 rounded-md border-input text-muted-foreground shadow-none hover:border-destructive hover:bg-transparent hover:text-destructive"
              :title="tr('Сбросить')"
              :aria-label="tr('Сбросить')"
              @click="clearTarget"
            ><X class="size-4" /></Button>
          </div>

          <!-- выпадающий список результатов поиска -->
          <div
            v-if="results.length"
            class="absolute left-0 right-0 top-10 z-20 max-h-64 overflow-y-auto rounded-popover border bg-popover p-1 shadow-popover"
          >
            <Button
              v-for="hit in results" :key="hit.id"
              type="button"
              variant="ghost"
              size="sm"
              class="h-auto w-full justify-start gap-2 rounded-sm px-2 py-1.5 text-left text-sm font-normal"
              @click="pickTarget(hit)"
            >
              <span class="min-w-0 flex-1 truncate">{{ hit.title || `#${hit.id}` }}</span>
              <Badge variant="secondary" class="shrink-0 px-1.5 py-0 font-normal">{{ hit.objectTypeName || hit.objectTypeKey }}</Badge>
            </Button>
          </div>
          <p v-else-if="searching" class="absolute left-0 top-10 text-xs text-muted-foreground">{{ tr('поиск…') }}</p>
        </div>

        <Button type="button" variant="default" size="sm" class="h-9 shrink-0" :disabled="saving || !target" @click="addLink">
          <Plus class="size-4" /> {{ tr('Добавить') }} </Button>
      </div>

      <p v-if="target" class="text-xs text-muted-foreground"> {{ tr('Цель:') }} <span class="font-medium text-foreground">{{ target.title || `#${target.id}` }}</span> (#{{ target.id }})
      </p>
    </div>
  </div>
</template>
