<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { formatDate as formatDateRu } from '@/lib/format';
import { onMounted, ref } from 'vue';
import { req } from '../http';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { toast } from '@/components/ui/sonner';
import { Plus, Trash2, Copy, Webhook, Send, AlertTriangle } from '@/components/icons';

// Вкладка «Webhooks»: AVATEAM шлёт подписанный (HMAC-SHA256) POST на внешний URL
// при доменных событиях. Ходим напрямую через authed `req` из '@/http' — НЕ api.ts.

interface WebhookInfo {
  id: number;
  name: string;
  url: string;
  events: string[];
  active: boolean;
  createdAt: string;
}
interface CreatedWebhook extends WebhookInfo {
  secret: string; // показывается ОДИН раз
}

// Доступные паттерны событий (таксономия из событийного ядра + шаблоны).
const EVENT_OPTIONS: { value: string; label: string }[] = [
  { value: '*', label: 'Все события (*)' },
  { value: 'record.*', label: 'Все по записям (record.*)' },
  { value: 'record.created', label: 'Запись создана' },
  { value: 'record.updated', label: 'Запись изменена' },
  { value: 'record.status_changed', label: 'Сменён статус' },
  { value: 'record.field_changed', label: 'Изменено поле' },
  { value: 'record.assignee_changed', label: 'Сменён исполнитель' },
  { value: 'record.deleted', label: 'Запись удалена' },
  { value: 'record.restored', label: 'Запись восстановлена из Корзины' },
  { value: 'action.added', label: 'Действие в ленте' },
  { value: 'message.received', label: 'Входящее сообщение' },
];

const webhooks = ref<WebhookInfo[]>([]);
const loading = ref(false);
const error = ref('');

// Форма создания.
const newName = ref('');
const newUrl = ref('');
const newEvents = ref<Set<string>>(new Set(['*']));
const creating = ref(false);

// Только что созданный вебхук: показываем secret один раз.
const freshSecret = ref<CreatedWebhook | null>(null);

// Идентификаторы вебхуков, по которым идёт операция (toggle/test), для блокировки кнопок.
const busy = ref<Set<number>>(new Set());

function message(e: unknown): string {
  return e instanceof Error ? e.message : 'Непредвиденная ошибка';
}

function formatDate(iso: string): string {
  return formatDateRu(iso, { withTime: true });
}

function eventLabel(value: string): string {
  return EVENT_OPTIONS.find((o) => o.value === value)?.label ?? value;
}

function toggleNewEvent(value: string): void {
  const next = new Set(newEvents.value);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  newEvents.value = next;
}

function setBusy(id: number, on: boolean): void {
  const next = new Set(busy.value);
  if (on) next.add(id);
  else next.delete(id);
  busy.value = next;
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    webhooks.value = await req<WebhookInfo[]>('/api/webhooks');
  } catch (e) {
    error.value = message(e);
  } finally {
    loading.value = false;
  }
}

async function create(): Promise<void> {
  const name = newName.value.trim();
  const url = newUrl.value.trim();
  if (!name || !url || creating.value) return;
  if (!newEvents.value.size) {
    toast.error('Выберите хотя бы одно событие');
    return;
  }
  creating.value = true;
  try {
    const created = await req<CreatedWebhook>('/api/webhooks', {
      method: 'POST',
      body: JSON.stringify({ name, url, events: [...newEvents.value] }),
    });
    freshSecret.value = created;
    newName.value = '';
    newUrl.value = '';
    newEvents.value = new Set(['*']);
    await load();
    toast.success(`Вебхук «${created.name}» создан`);
  } catch (e) {
    toast.error(message(e));
  } finally {
    creating.value = false;
  }
}

async function toggleActive(wh: WebhookInfo): Promise<void> {
  if (busy.value.has(wh.id)) return;
  setBusy(wh.id, true);
  const nextActive = !wh.active;
  try {
    const updated = await req<WebhookInfo>(`/api/webhooks/${wh.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: nextActive }),
    });
    webhooks.value = webhooks.value.map((w) => (w.id === wh.id ? updated : w));
    toast.success(nextActive ? 'Вебхук включён' : 'Вебхук выключен');
  } catch (e) {
    toast.error(message(e));
  } finally {
    setBusy(wh.id, false);
  }
}

async function remove(wh: WebhookInfo): Promise<void> {
  if (!(await confirmAction(`Удалить вебхук «${wh.name}»?`, {'effect': 'Доставка новых событий по этому вебхуку прекратится.', 'scope': 'Выбранный вебхук; уже отправленные запросы не отменяются.', 'undo': 'Восстановления нет; подключение можно создать заново.'}))) return;
  try {
    await req<{ ok: boolean }>(`/api/webhooks/${wh.id}`, { method: 'DELETE' });
    webhooks.value = webhooks.value.filter((w) => w.id !== wh.id);
    if (freshSecret.value?.id === wh.id) freshSecret.value = null;
    toast.success('Вебхук удалён');
  } catch (e) {
    toast.error(message(e));
  }
}

async function test(wh: WebhookInfo): Promise<void> {
  if (busy.value.has(wh.id)) return;
  setBusy(wh.id, true);
  try {
    const { delivered } = await req<{ delivered: boolean }>(`/api/webhooks/${wh.id}/test`, {
      method: 'POST',
    });
    if (delivered) toast.success('Тестовое событие доставлено (HTTP 2xx)');
    else toast.error('Доставка не удалась — проверьте URL получателя');
  } catch (e) {
    toast.error(message(e));
  } finally {
    setBusy(wh.id, false);
  }
}

async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${label} скопирован`);
  } catch {
    toast.error('Не удалось скопировать');
  }
}

function dismissFresh(): void {
  freshSecret.value = null;
}

onMounted(load);
</script>

<template>
  <Banner v-if="error" tone="danger">{{ error }}</Banner>

  <div v-else class="grid items-start gap-4 lg:grid-cols-[1fr_380px]">
    <!-- Левая колонка: список вебхуков -->
    <div class="flex flex-col gap-4">
      <!-- Свежесозданный секрет (один раз) -->
      <Card v-if="freshSecret" class="border-status-warning-border bg-status-warning-bg">
        <CardHeader class="flex flex-row items-center gap-2 space-y-0">
          <AlertTriangle class="size-5 text-status-warning-fg" />
          <CardTitle class="text-base">Секрет вебхука «{{ freshSecret.name }}»</CardTitle>
        </CardHeader>
        <CardContent class="flex flex-col gap-2">
          <p class="text-sm text-status-warning-fg">
            Сохраните секрет сейчас — он показывается <strong>один раз</strong>. Им проверяется
            подпись <code class="rounded bg-muted px-1">X-AvaTeam-Signature</code> на стороне получателя.
          </p>
          <div class="flex items-center gap-2">
            <Input :model-value="freshSecret.secret" readonly class="h-9 font-mono text-sm" />
            <Button type="button" variant="default" size="sm" class="shrink-0" @click="copyText(freshSecret.secret, 'Секрет')">
              <Copy class="size-4" /> Копировать
            </Button>
          </div>
          <div>
            <Button type="button" variant="ghost" size="sm" @click="dismissFresh">Я сохранил секрет</Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader class="flex flex-row items-center gap-2 space-y-0">
          <Webhook class="size-5 text-primary" />
          <CardTitle class="text-base">Исходящие вебхуки</CardTitle>
        </CardHeader>
        <CardContent class="flex flex-col gap-2">
          <ul class="flex flex-col divide-y">
            <li v-for="wh in webhooks" :key="wh.id" class="flex flex-col gap-2 py-3">
              <div class="flex items-start gap-3">
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-2">
                    <span class="truncate text-sm font-medium text-foreground">{{ wh.name }}</span>
                    <span
                      :class="wh.active
                        ? 'rounded-full bg-status-success-bg px-2 py-0.5 text-xs font-medium text-status-success-fg'
                        : 'rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground'"
                    >{{ wh.active ? 'активен' : 'выключен' }}</span>
                  </div>
                  <div class="truncate font-mono text-xs text-muted-foreground">{{ wh.url }}</div>
                  <div class="mt-1 flex flex-wrap gap-1">
                    <span
                      v-for="ev in wh.events" :key="ev"
                      class="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground"
                    >{{ eventLabel(ev) }}</span>
                  </div>
                  <div class="mt-1 text-xs text-muted-foreground">Создан {{ formatDate(wh.createdAt) }}</div>
                </div>
                <div class="flex shrink-0 items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    :selected="wh.active"
                    :aria-pressed="wh.active"
                    :disabled="busy.has(wh.id)"
                    :class="!wh.active ? 'text-muted-foreground' : ''"
                    @click="toggleActive(wh)"
                  >{{ wh.active ? 'Вкл' : 'Выкл' }}</Button>
                </div>
              </div>
              <ButtonGroup :attached="false" class="gap-2" :aria-label="`Действия с вебхуком ${wh.name}`">
                <Button type="button" variant="outline" size="sm" :disabled="busy.has(wh.id)" @click="test(wh)">
                  <Send class="size-4" /> Тест
                </Button>
                <Button
                  type="button"
                  variant="destructive-soft"
                  size="sm"
                  @click="remove(wh)"
                >
                  <Trash2 class="size-4" /> Удалить
                </Button>
              </ButtonGroup>
            </li>
            <li v-if="!webhooks.length && !loading" class="py-8 text-center text-sm text-muted-foreground">
              Вебхуков пока нет. Создайте первый справа, чтобы получать события Team ERP во внешней системе.
            </li>
            <li v-if="loading" class="py-8 text-center text-sm text-muted-foreground">Загрузка…</li>
          </ul>
        </CardContent>
      </Card>
    </div>

    <!-- Правая колонка: форма создания -->
    <Card>
      <CardHeader>
        <CardTitle class="text-base">Новый вебхук</CardTitle>
      </CardHeader>
      <CardContent class="flex flex-col gap-4">
        <div class="flex flex-col gap-1.5">
          <label class="text-xs font-medium text-muted-foreground">Название</label>
          <Input v-model="newName" placeholder="Напр. Уведомления в Slack" class="h-9" />
        </div>
        <div class="flex flex-col gap-1.5">
          <label class="text-xs font-medium text-muted-foreground">URL получателя</label>
          <Input v-model="newUrl" placeholder="https://example.com/hooks/avateam" class="h-9 font-mono text-sm" />
        </div>
        <div class="flex flex-col gap-1.5">
          <label class="text-xs font-medium text-muted-foreground">События</label>
          <div class="flex flex-col gap-0.5 rounded-md border p-1.5">
            <label
              v-for="opt in EVENT_OPTIONS" :key="opt.value"
              class="flex min-h-7 cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm transition-colors hover:bg-muted/50"
            >
              <Checkbox
                :model-value="newEvents.has(opt.value)"
                @update:model-value="toggleNewEvent(opt.value)"
              />
              <span>{{ opt.label }}</span>
            </label>
          </div>
        </div>
        <p class="text-xs text-muted-foreground">
          Секрет для HMAC-подписи сгенерируется автоматически и будет показан один раз после создания.
        </p>
        <Button
          type="button"
          variant="default"
          size="default"
          class="w-full"
          :disabled="!newName.trim() || !newUrl.trim() || !newEvents.size || creating"
          @click="create"
        >
          <Plus class="size-4" /> Создать вебхук
        </Button>
      </CardContent>
    </Card>
  </div>
</template>
