<script setup lang="ts">
// Консоль багрепортов жучка: учёт нерешённых/решённых, скриншот и диагностика
// по клику, передача ответственного, «Устранён» с комментарием (репортёру
// уходит тост «проверьте ещё раз»). Самодостаточный компонент вкладки админки.
import { computed, onMounted, ref } from 'vue';
import { formatDate } from '@/lib/format';
import { req } from '../http';
import { api, type BugReport } from '../api';
import type { AdminUser } from './admin-types';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Toolbar } from '@/components/ui/toolbar';
import {
  Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableEmpty,
} from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/components/ui/sonner';
import { Loader2, Check, RotateCcw, ImageOff, UserCog, Paperclip, MessageSquare } from '@/components/icons';
import { currentUser } from '../auth';
import BugFiles from '../bugs/BugFiles.vue';
import BugThread from '../bugs/BugThread.vue';
import { localeHeader, t } from '@/i18n';

type StatusFilter = 'open' | 'resolved' | 'all';

const reports = ref<BugReport[]>([]);
const loading = ref(false);
const statusFilter = ref<StatusFilter>('open');
const pendingId = ref<number | null>(null);

// Сотрудники для передачи ответственного и назначения по репорту.
const users = ref<AdminUser[]>([]);
const defaultAssignee = ref<number | null>(null);

// Открытая карточка репорта (скриншот + диагностика + решение).
const openedReport = ref<BugReport | null>(null);
const resolutionComment = ref('');

const FILTER_OPTIONS: readonly SegmentedOption<StatusFilter>[] = [
  { value: 'open', label: t('Нерешённые') },
  { value: 'resolved', label: t('Решённые') },
  { value: 'all', label: t('Все') },
];

const activeStaff = computed(() =>
  users.value.filter((u) => u.status === 'active' && u.kind === 'staff'),
);

const cardOpen = computed({
  get: () => openedReport.value !== null,
  set: (v: boolean) => { if (!v) openedReport.value = null; },
});

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    reports.value = await api.bugReports(statusFilter.value);
  } catch (e) {
    toast.error(message(e));
  } finally {
    loading.value = false;
  }
}

async function loadMeta(): Promise<void> {
  try {
    const [list, assignee] = await Promise.all([
      req<AdminUser[]>('/api/admin/users'),
      api.bugAssignee(),
    ]);
    users.value = list;
    defaultAssignee.value = assignee.userId;
  } catch {
    // Селектор сотрудников не критичен для списка репортов.
  }
}

async function setFilter(next: StatusFilter): Promise<void> {
  statusFilter.value = next;
  await load();
}

async function changeDefaultAssignee(value: unknown): Promise<void> {
  const userId = Number(value);
  if (!userId) return;
  try {
    await api.setBugAssignee(userId);
    defaultAssignee.value = userId;
    toast.success(t('Ответственный за баги изменён — новые репорты будут падать на него'));
  } catch (e) {
    toast.error(message(e));
  }
}

async function reassign(r: BugReport, value: unknown): Promise<void> {
  const userId = Number(value);
  if (!userId || userId === r.assigneeId) return;
  pendingId.value = r.id;
  try {
    await api.patchBugReport(r.id, { assigneeId: userId });
    await load();
  } catch (e) {
    toast.error(message(e));
  } finally {
    pendingId.value = null;
  }
}

function openReport(r: BugReport): void {
  openedReport.value = r;
  resolutionComment.value = '';
}

async function resolve(r: BugReport): Promise<void> {
  pendingId.value = r.id;
  try {
    await api.patchBugReport(r.id, {
      status: 'resolved',
      resolutionComment: resolutionComment.value.trim() || undefined,
    });
    toast.success(t('Репорт #{v0} закрыт — репортёр получит уведомление', { v0: r.id }));
    openedReport.value = null;
    await load();
  } catch (e) {
    toast.error(message(e));
  } finally {
    pendingId.value = null;
  }
}

async function reopen(r: BugReport): Promise<void> {
  pendingId.value = r.id;
  try {
    await api.patchBugReport(r.id, { status: 'open' });
    await load();
  } catch (e) {
    toast.error(message(e));
  } finally {
    pendingId.value = null;
  }
}

function fmtDate(iso: string): string {
  return formatDate(iso, { withTime: true });
}

/** Короткая техсводка для карточки (без скриншота и хвоста консоли). */
function diagSummary(d: Record<string, unknown>): string {
  const pick = ['taskId', 'build', 'viewport', 'screen', 'dpr', 'section', 'url', 'userAgent'] as const;
  return pick
    .filter((k) => d[k] != null)
    .map((k) => `${k}: ${String(d[k])}`)
    .join('\n');
}

function requestLines(d: Record<string, unknown>): string[] {
  if (!Array.isArray(d.network)) return [];
  return d.network.slice(-30).flatMap(entry => {
    if (!entry || typeof entry !== 'object') return [];
    return [t('/api/{v0} · {v1} · {v2} мс', { v0: String(entry.area), v1: entry.status || t('нет статуса'), v2: entry.duration })];
  });
}

function consoleLines(d: Record<string, unknown>): string[] {
  const tail = d.consoleTail;
  if (!Array.isArray(tail)) return [];
  return tail.slice(-10).map((e) => {
    const entry = e as { time?: string; kind?: string; text?: string };
    return `${(entry.time ?? '').slice(11, 19)} [${entry.kind ?? '?'}] ${entry.text ?? ''}`;
  });
}

/** Скриншот отдаёт бэк по токену: для <img> нужен же токен — берём data-URL через fetch. */
const screenshotUrl = ref<string | null>(null);
async function loadScreenshot(r: BugReport): Promise<void> {
  screenshotUrl.value = null;
  if (!r.hasScreenshot) return;
  try {
    const res = await fetch(`/api/bug-reports/${r.id}/screenshot`, {
      headers: {
        Authorization: `Bearer ${localStorage.getItem('avateam.token') ?? ''}`,
        ...localeHeader(),
      },
    });
    if (!res.ok) return;
    screenshotUrl.value = URL.createObjectURL(await res.blob());
  } catch {
    // Нет скриншота — карточка живёт текстом и диагностикой.
  }
}

function openCard(r: BugReport): void {
  openReport(r);
  void loadScreenshot(r);
}

/** Скриншот в полный размер — отдельной вкладкой, без зума внутри карточки. */
function openScreenshotFull(): void {
  if (screenshotUrl.value) window.open(screenshotUrl.value, '_blank', 'noopener');
}

/** Переназначить из карточки, не возвращаясь к списку. */
async function reassignOpened(value: unknown): Promise<void> {
  const r = openedReport.value;
  if (!r) return;
  await reassign(r, value);
  const fresh = reports.value.find((x) => x.id === r.id);
  if (fresh) openedReport.value = fresh;
}

/** Где случилось: раздел и адрес из диагностики, если репортёр их прислал. */
function whereHappened(d: Record<string, unknown>): { section: string | null; url: string | null; build: string | null } {
  return {
    section: typeof d.section === 'string' && d.section ? d.section : null,
    url: typeof d.url === 'string' && d.url ? d.url : null,
    build: typeof d.build === 'string' && d.build ? d.build : null,
  };
}

onMounted(() => { void load(); void loadMeta(); });
</script>

<template>
  <div class="flex flex-col gap-3">
    <!-- Ответственный за баги: новые репорты падают на него -->
    <Toolbar variant="plain" :aria-label="t('Фильтры консоли багрепортов')" class="justify-between gap-3">
      <SegmentedControl
        :model-value="statusFilter"
        :options="FILTER_OPTIONS"
        mode="radio"
        size="default"
        :aria-label="t('Статус багрепортов')"
        @update:model-value="setFilter"
      />

      <div class="flex items-center gap-2 text-sm text-muted-foreground">
        <UserCog class="size-4" />
        <span>{{ t('Ответственный за баги') }}</span>
        <Select
          :model-value="defaultAssignee != null ? String(defaultAssignee) : ''"
          @update:model-value="changeDefaultAssignee"
        >
          <SelectTrigger class="h-8 w-auto min-w-44 text-foreground" :aria-label="t('Ответственный за баги')">
            <SelectValue placeholder="—" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="u in activeStaff" :key="u.id" :value="String(u.id)">
              {{ [u.name, u.surname].filter(Boolean).join(' ') || u.login }}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
    </Toolbar>

    <Card>
      <CardContent class="p-0">
        <div v-if="loading" class="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
          <Loader2 class="size-4 animate-spin" /> {{ t('Загрузка…') }} </div>
        <Table v-else>
          <TableHeader>
            <TableRow>
              <TableHead>#</TableHead>
              <TableHead>{{ t('Когда') }}</TableHead>
              <TableHead>{{ t('Кто') }}</TableHead>
              <TableHead>{{ t('Описание') }}</TableHead>
              <TableHead>{{ t('Назначен') }}</TableHead>
              <TableHead>{{ t('Статус') }}</TableHead>
              <TableHead class="text-right">{{ t('Действия') }}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableEmpty v-if="reports.length === 0" :colspan="7">
              {{ statusFilter === 'open' ? t('Нерешённых багов нет') : t('Репортов нет') }}
            </TableEmpty>
            <TableRow
              v-for="r in reports" :key="r.id"
              class="cursor-pointer"
              tabindex="0"
              @keydown.enter.self.prevent="openCard(r)"
              @keydown.space.self.prevent="openCard(r)"
              @click="openCard(r)"
            >
              <TableCell class="text-muted-foreground">{{ r.id }}</TableCell>
              <TableCell class="whitespace-nowrap text-muted-foreground">{{ fmtDate(r.createdAt) }}</TableCell>
              <TableCell class="whitespace-nowrap">{{ r.reporterName }}</TableCell>
              <TableCell class="max-w-72">
                <span class="block truncate" :title="r.description">{{ r.description || '—' }}</span>
                <!-- Где идёт разбор, видно из списка: иначе про ответ репортёра
                     узнают, только открыв каждый репорт по очереди. -->
                <span
                  v-if="r.fileCount > 0 || r.commentCount > 0"
                  class="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground"
                >
                  <span v-if="r.fileCount > 0" class="inline-flex items-center gap-0.5">
                    <Paperclip class="size-3" />{{ r.fileCount }}
                  </span>
                  <span v-if="r.commentCount > 0" class="inline-flex items-center gap-0.5">
                    <MessageSquare class="size-3" />{{ r.commentCount }}
                  </span>
                </span>
              </TableCell>
              <TableCell @click.stop>
                <Select
                  :model-value="r.assigneeId != null ? String(r.assigneeId) : ''"
                  :disabled="pendingId === r.id"
                  @update:model-value="(v) => reassign(r, v)"
                >
                  <SelectTrigger class="h-8 max-w-44" :aria-label="t('Назначенный по репорту')">
                    <SelectValue placeholder="—" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="u in activeStaff" :key="u.id" :value="String(u.id)">
                      {{ [u.name, u.surname].filter(Boolean).join(' ') || u.login }}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </TableCell>
              <TableCell>
                <span
                  class="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium"
                  :class="r.status === 'open'
                    ? 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-fg)]'
                    : 'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-fg)]'"
                >{{ r.status === 'open' ? t('Не решён') : t('Решён') }}</span>
              </TableCell>
              <TableCell @click.stop>
                <div class="flex items-center justify-end gap-1.5">
                  <Button
                    v-if="r.status === 'open'"
                    type="button" variant="default" size="sm" class="gap-1.5"
                    :disabled="pendingId === r.id"
                    @click="openCard(r)"
                  >
                    <Check class="size-4" /> {{ t('Разобрать') }} </Button>
                  <Button
                    v-else
                    type="button" size="sm" variant="outline" class="gap-1.5"
                    :disabled="pendingId === r.id"
                    @click="reopen(r)"
                  >
                    <RotateCcw class="size-4" /> {{ t('Переоткрыть') }} </Button>
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </CardContent>
    </Card>

    <!-- Карточка репорта: слева скриншот и диагностика, справа — что случилось
         и решение. Раньше всё шло столбиком: описание терялось над огромным
         скриншотом, а поле ответа уезжало вниз за прокрутку. -->
    <Dialog v-model:open="cardOpen">
      <DialogContent v-if="openedReport" class="w-[min(84rem,calc(100vw-2rem))] max-w-none">
        <DialogHeader>
          <DialogTitle> {{ t('Репорт #') }}{{ openedReport.id }} — {{ openedReport.reporterName }},
            {{ fmtDate(openedReport.createdAt) }}
          </DialogTitle>
        </DialogHeader>

        <div class="grid max-h-[78vh] gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
          <!-- левая колонка: скриншот и техника -->
          <div class="order-2 flex min-h-0 flex-col gap-3 overflow-y-auto lg:order-1">
            <div class="overflow-hidden rounded-lg border border-border bg-muted/30">
              <Button
                v-if="screenshotUrl"
                type="button"
                variant="ghost"
                class="block h-auto w-full cursor-zoom-in rounded-none border-0 p-0 hover:bg-transparent active:bg-transparent motion-safe:active:translate-y-0"
                :title="t('Открыть в полный размер')"
                :aria-label="t('Открыть в полный размер')"
                @click="openScreenshotFull"
              >
                <img
                  :src="screenshotUrl"
                  :alt="t('Скриншот из репорта')"
                  class="w-full object-contain"
                />
              </Button>
              <div v-else class="flex items-center gap-2 px-3 py-4 text-sm text-muted-foreground">
                <ImageOff class="size-4" />
                {{ openedReport.hasScreenshot ? t('Скриншот загружается…') : t('Скриншота нет') }}
              </div>
            </div>

            <details class="rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs">
              <summary class="cursor-pointer select-none font-medium">{{ t('Техническая диагностика') }}</summary>
              <pre class="mt-2 whitespace-pre-wrap break-all">{{ diagSummary(openedReport.diagnostics) }}</pre>
              <details v-if="requestLines(openedReport.diagnostics).length" class="mt-2">
                <summary class="cursor-pointer">{{ t('Запросы к API за последние две минуты') }}</summary>
                <pre class="mt-2 whitespace-pre-wrap break-all">{{ requestLines(openedReport.diagnostics).join('\n') }}</pre>
              </details>
              <template v-if="consoleLines(openedReport.diagnostics).length">
                <p class="mt-2 font-medium">{{ t('Последние ошибки консоли:') }}</p>
                <pre class="whitespace-pre-wrap break-all">{{ consoleLines(openedReport.diagnostics).join('\n') }}</pre>
              </template>
            </details>
          </div>

          <!-- правая колонка: описание, где случилось, решение -->
          <aside class="order-1 flex min-h-0 flex-col gap-3 overflow-y-auto lg:order-2">
            <section class="rounded-lg border border-border bg-muted/40 px-3 py-2.5">
              <h3 class="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Что произошло') }}</h3>
              <p class="whitespace-pre-wrap text-sm leading-relaxed">{{ openedReport.description || t('Без описания') }}</p>
            </section>

            <!-- Вложения и разбор: снимок «до», файл, который не открылся,
                 уточняющий вопрос репортёру — всё рядом с самим репортом. -->
            <BugFiles :key="`files-${openedReport.id}`" :report-id="openedReport.id" />

            <BugThread
              :key="`thread-${openedReport.id}`"
              :report-id="openedReport.id"
              :me-id="currentUser?.id ?? null"
              @sent="load()"
            />

            <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <dt>{{ t('Раздел') }}</dt>
              <dd class="text-foreground">{{ whereHappened(openedReport.diagnostics).section ?? '—' }}</dd>
              <dt>{{ t('Адрес') }}</dt>
              <dd class="truncate">
                <a
                  v-if="whereHappened(openedReport.diagnostics).url && /^https?:\/\//i.test(whereHappened(openedReport.diagnostics).url!)"
                  :href="whereHappened(openedReport.diagnostics).url!"
                  target="_blank" rel="noopener noreferrer"
                  class="text-primary underline-offset-2 hover:underline"
                >{{ whereHappened(openedReport.diagnostics).url }}</a>
                <span v-else-if="whereHappened(openedReport.diagnostics).url">{{ whereHappened(openedReport.diagnostics).url }}</span>
                <template v-else>—</template>
              </dd>
              <dt>{{ t('Сборка') }}</dt>
              <dd>{{ whereHappened(openedReport.diagnostics).build ?? '—' }}</dd>
              <dt>{{ t('Назначен') }}</dt>
              <dd>
                <Select
                  :model-value="openedReport.assigneeId != null ? String(openedReport.assigneeId) : ''"
                  :disabled="pendingId === openedReport.id"
                  @update:model-value="reassignOpened"
                >
                  <SelectTrigger class="h-7 w-full text-xs text-foreground" :aria-label="t('Назначенный по репорту')">
                    <SelectValue placeholder="—" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="u in activeStaff" :key="u.id" :value="String(u.id)">
                      {{ [u.name, u.surname].filter(Boolean).join(' ') || u.login }}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </dd>
            </dl>

            <Banner
              v-if="openedReport.status === 'resolved'"
              tone="success"
              :title="t('Решён {v0}', { v0: openedReport.resolvedAt ? fmtDate(openedReport.resolvedAt) : '' }).trim()"
            >
              <p v-if="openedReport.resolutionComment" class="whitespace-pre-wrap">
                {{ openedReport.resolutionComment }}
              </p>
              <template #actions>
                <Button
                  type="button" size="sm" variant="outline" class="gap-1.5"
                  :disabled="pendingId === openedReport.id"
                  @click="reopen(openedReport); openedReport = null"
                >
                  <RotateCcw class="size-4" /> {{ t('Переоткрыть') }} </Button>
              </template>
            </Banner>

            <section v-else class="mt-auto flex flex-col gap-2">
              <h3 class="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{{ t('Решение') }}</h3>
              <Textarea
                v-model="resolutionComment"
                :rows="5"
                :placeholder="t('Что сделано и как проверить — попадёт в уведомление репортёру (необязательно)')"
              />
              <Button
                type="button"
                variant="default"
                size="default"
                class="w-full gap-1.5"
                :disabled="pendingId === openedReport.id"
                @click="resolve(openedReport)"
              >
                <Loader2 v-if="pendingId === openedReport.id" class="size-4 animate-spin" />
                <Check v-else class="size-4" /> {{ t('Баг устранён') }} </Button>
              <Button type="button" variant="ghost" size="default" class="w-full" @click="openedReport = null">{{ t('Закрыть') }}</Button>
            </section>
          </aside>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>
