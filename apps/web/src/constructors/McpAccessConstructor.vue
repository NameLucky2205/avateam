<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { formatDate as formatDateRu } from '@/lib/format';
import { computed, onMounted, ref } from 'vue';
import { req } from '../http';
import { currentUser } from '../auth';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { toast } from '@/components/ui/sonner';
import { Plus, Trash2, Copy, KeyRound, Plug, AlertTriangle, ScrollText, CalendarClock, Wrench } from '@/components/icons';
import KeyTtlPicker from './KeyTtlPicker.vue';
import KeyToolPicker from './KeyToolPicker.vue';
import McpActionHistory from './McpActionHistory.vue';
import { currentKeyTools, defaultKeyTools, sameKeyTools, type KeyTool } from './key-tools';
import {
  DEFAULT_KEY_TTL, expiryClass, expiryLabel, formatKeyDate, ttlBody,
  type KeyExpiryState, type KeyTtlChoice,
} from './key-expiry';

// Вкладка «MCP-доступ»: внешние AI (Claude Desktop / Cursor) подключаются к
// AVATEAM по протоколу MCP через POST {origin}/api/mcp с Bearer-токеном (API-ключ).
// Ходим напрямую через authed `req` из '@/http' — НЕ через api.ts.

interface ApiKeyInfo {
  id: number;
  name: string;
  lastUsedAt: string | null;
  createdAt: string;
  expiresAt: string;
  expiryState: KeyExpiryState;
  roleLimit: 'member' | 'admin' | null;
  allowedTools: string[] | null;
}
interface CreatedApiKey {
  id: number;
  name: string;
  token: string; // показывается ОДИН раз
  createdAt: string;
  expiresAt: string;
  roleLimit: 'member' | 'admin';
  allowedTools: string[];
}

const props = defineProps<{ rulesOnly?: boolean }>();
const mcpUrl = computed(() => `${window.location.origin}/api/mcp`);

const keys = ref<ApiKeyInfo[]>([]);
const historyKey = ref('all');
const loading = ref(false);
const error = ref('');

const newKeyName = ref('');
const creating = ref(false);
const keyTools = ref<KeyTool[]>([]);
const toolsLoaded = ref(false);
const toolsError = ref('');
const newKeyRoleLimit = ref<'member' | 'admin'>('member');
const selectedTools = ref<string[]>([]);
const canChooseAdmin = computed(() => currentUser.value?.role === 'owner'
  || (currentUser.value?.role === 'admin' && currentUser.value.permissionRoleId == null));
const denied = computed(() => toolsLoaded.value && !keyTools.value.length);
const toolsAvailable = computed(() => toolsLoaded.value && keyTools.value.length > 0);
const canCreateKey = computed(() => !!newKeyName.value.trim() && !!newKeyBody.value && toolsAvailable.value
  && selectedTools.value.length > 0 && !creating.value && !freshToken.value);

async function loadTools(): Promise<void> {
  toolsError.value='';toolsLoaded.value=false;
  extendingId.value = null;
  toolsEditId.value = null;
  selectedTools.value = [];
  try {
    keyTools.value=await req<KeyTool[]>('/api/mcp/key-tools');
    selectedTools.value=defaultKeyTools(keyTools.value);
    toolsLoaded.value=true;
  } catch (e) { toolsError.value=message(e); }
}
function roleLabel(role:'member'|'admin'|null):string {
  return role==='member' ? 'Участник' : role==='admin' ? 'Администратор' : 'По правам владельца';
}
// Срок нового ключа: обязателен, по умолчанию 90 дней (№60679).
const newKeyTtl = ref<KeyTtlChoice>(DEFAULT_KEY_TTL);
const newKeyDate = ref('');
const newKeyBody = computed(() => ttlBody(newKeyTtl.value, newKeyDate.value));

// Только что созданный ключ: показываем plaintext один раз с предупреждением.
const freshToken = ref<CreatedApiKey | null>(null);
const revealToken = ref(false);

function message(e: unknown): string {
  return e instanceof Error ? e.message : 'Непредвиденная ошибка';
}

function formatDate(iso: string | null): string {
  return formatDateRu(iso, { withTime: true });
}

async function loadKeys(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    keys.value = await req<ApiKeyInfo[]>('/api/mcp/keys');
    if (!keys.value.some(key => String(key.id) === historyKey.value)) historyKey.value = 'all';
  } catch (e) {
    error.value = message(e);
  } finally {
    loading.value = false;
  }
}

async function createKey(): Promise<void> {
  const name = newKeyName.value.trim();
  const ttl = newKeyBody.value;
  if (!name || !ttl || !canCreateKey.value) return;
  creating.value = true;
  try {
    const created = await req<CreatedApiKey>('/api/mcp/keys', {
      method: 'POST',
      body: JSON.stringify({ name, ...ttl,roleLimit:newKeyRoleLimit.value,allowedTools:selectedTools.value }),
    });
    revealToken.value = false;
    freshToken.value = created;
    newKeyName.value = '';
    await loadKeys();
    toast.success(`Ключ «${created.name}» создан`);
  } catch (e) {
    toast.error(message(e));
  } finally {
    creating.value = false;
  }
}

async function revokeKey(key: ApiKeyInfo): Promise<void> {
  if (!(await confirmAction(`Отозвать ключ «${key.name}»?`, {
    effect: 'Ключ перестанет давать доступ к платформе.',
    scope: 'Все приложения и агенты, использующие этот ключ.',
    undo: 'Создайте новый ключ и обновите его в подключённых приложениях.',
  }, { destructive: true, confirmLabel: 'Отозвать' }))) return;
  try {
    await req<{ ok: boolean }>(`/api/mcp/keys/${key.id}`, { method: 'DELETE' });
    keys.value = keys.value.filter((k) => k.id !== key.id);
    if (historyKey.value === String(key.id)) historyKey.value = 'all';
    if (freshToken.value?.id === key.id) freshToken.value = null;
    toast.success('Ключ отозван');
  } catch (e) {
    toast.error(message(e));
  }
}

// ─── Продление ключа ─────────────────────────────────────────────────────────
// Продлить можно только свой ключ — как и выдать. Срок считается от сегодня.
const extendingId = ref<number | null>(null);
const extendTtl = ref<KeyTtlChoice>(DEFAULT_KEY_TTL);
const extendDate = ref('');
const extending = ref(false);
const extendBody = computed(() => ttlBody(extendTtl.value, extendDate.value));

function startExtend(key: ApiKeyInfo): void {
  extendingId.value = key.id;
  extendTtl.value = DEFAULT_KEY_TTL;
  extendDate.value = '';
}

async function extendKey(key: ApiKeyInfo): Promise<void> {
  const ttl = extendBody.value;
  if (!ttl || extending.value || !toolsAvailable.value) return;
  extending.value = true;
  try {
    const updated = await req<ApiKeyInfo>(`/api/mcp/keys/${key.id}/extend`, {
      method: 'POST',
      body: JSON.stringify(ttl),
    });
    keys.value = keys.value.map((k) => (k.id === updated.id ? updated : k));
    extendingId.value = null;
    toast.success(`Ключ «${updated.name}» действует до ${formatKeyDate(updated.expiresAt)}`);
  } catch (e) {
    toast.error(message(e));
  } finally {
    extending.value = false;
  }
}

// ─── Инструменты выданного ключа ─────────────────────────────────────────────
// Старый ключ без списка сохраняем уже с явным набором инструментов.
const toolsEditId = ref<number | null>(null);
const toolsEditInitial = ref<string[]>([]);
const toolsEditSelected = ref<string[]>([]);
const savingTools = ref(false);
const canSaveTools = computed(() => toolsAvailable.value && !savingTools.value && toolsEditSelected.value.length > 0
  && !sameKeyTools(toolsEditSelected.value, toolsEditInitial.value));

function toolsSummary(key: ApiKeyInfo): string {
  if (!toolsLoaded.value) return 'Нет данных о доступе';
  if (denied.value) return 'Доступ ограничен';
  if (key.allowedTools == null) return 'Все инструменты в пределах политики, кроме почты и журнала посещений';
  const count = currentKeyTools(key.allowedTools, keyTools.value).length;
  return count === key.allowedTools.length ? `Инструментов: ${count}` : `Доступно инструментов: ${count} из ${key.allowedTools.length}`;
}

function startToolsEdit(key: ApiKeyInfo): void {
  const current = currentKeyTools(key.allowedTools, keyTools.value);
  toolsEditId.value = key.id;
  toolsEditInitial.value = key.allowedTools ?? current;
  toolsEditSelected.value = current;
}

async function saveKeyTools(key: ApiKeyInfo): Promise<void> {
  if (!canSaveTools.value) return;
  savingTools.value = true;
  try {
    const updated = await req<ApiKeyInfo>(`/api/mcp/keys/${key.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ allowedTools: toolsEditSelected.value }),
    });
    keys.value = keys.value.map((k) => (k.id === updated.id ? updated : k));
    toolsEditId.value = null;
    toast.success(`Ключ «${updated.name}»: инструментов ${updated.allowedTools?.length ?? 0}`);
  } catch (e) {
    toast.error(message(e));
  } finally {
    savingTools.value = false;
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
  freshToken.value = null;
}

// ─── Правила оформления для агентов ───────────────────────────────────────────
// Одни на весь аккаунт: любой подключённый ключ получает их в MCP initialize,
// поэтому новому агенту ничего отдельно не настраивают — он приходит уже с ними.

interface AgentRules {
  enabled: boolean;
  text: string;
  updatedAt: string | null;
}

const rules = ref<AgentRules | null>(null);
const rulesText = ref('');
const rulesEnabled = ref(true);
const savingRules = ref(false);

const canEditRules = computed(() => props.rulesOnly && canChooseAdmin.value);
const rulesFailed = ref(false);

const rulesChanged = computed(
  () => !!rules.value && (rulesText.value !== rules.value.text || rulesEnabled.value !== rules.value.enabled)
);

function applyRules(loaded: AgentRules): void {
  rules.value = loaded;
  rulesText.value = loaded.text;
  rulesEnabled.value = loaded.enabled;
}

async function loadRules(): Promise<void> {
  if (!canEditRules.value) return;
  rulesFailed.value = false;
  try {
    applyRules(await req<AgentRules>('/api/mcp/agent-rules'));
  } catch {
    rulesFailed.value = true;
  }
}

async function saveRules(): Promise<void> {
  if (savingRules.value || !canEditRules.value) return;
  savingRules.value = true;
  try {
    applyRules(
      await req<AgentRules>('/api/mcp/agent-rules', {
        method: 'PUT',
        body: JSON.stringify({ enabled: rulesEnabled.value, text: rulesText.value }),
      })
    );
    toast.success('Правила сохранены — новые агенты получат их при подключении');
  } catch (e) {
    toast.error(message(e));
  } finally {
    savingRules.value = false;
  }
}

/** Пустой текст на сервере означает возврат к умолчанию — им и сбрасываем. */
async function resetRules(): Promise<void> {
  if (savingRules.value || !canEditRules.value) return;
  if (!(await confirmAction('Вернуть правила по умолчанию? Ваш текст будет заменён.', {'effect': 'Ваш текст правил заменится стандартным.', 'scope': 'Правила оформления для агентов.', 'undo': 'Скопируйте свой текст заранее; для возврата вставьте его и сохраните.'}))) return;
  savingRules.value = true;
  try {
    applyRules(
      await req<AgentRules>('/api/mcp/agent-rules', { method: 'PUT', body: JSON.stringify({ text: '' }) })
    );
    toast.success('Правила возвращены к умолчанию');
  } catch (e) {
    toast.error(message(e));
  } finally {
    savingRules.value = false;
  }
}

onMounted(() => {
  if (props.rulesOnly) {
    void loadRules();
    return;
  }
  void loadKeys();
  void loadTools();
});
</script>

<template>
  <template v-if="rulesOnly">
    <Banner v-if="rulesFailed" tone="danger">
      Не удалось загрузить правила оформления.
      <template #actions>
        <Button type="button" variant="outline" size="xs" @click="loadRules">Повторить</Button>
      </template>
    </Banner>
    <Card v-else-if="rules">
      <CardHeader class="flex flex-row items-center gap-2 space-y-0">
        <ScrollText class="size-5 text-primary" />
        <CardTitle class="text-base">Правила оформления для агентов</CardTitle>
      </CardHeader>
      <CardContent class="flex flex-col gap-4">
        <label class="flex items-start gap-2.5">
          <Checkbox
            :model-value="rulesEnabled"
            :disabled="!canEditRules"
            aria-label="Применять правила ко всем агентам"
            class="mt-0.5"
            @update:model-value="rulesEnabled = $event === true"
          />
          <span class="text-sm">
            <span class="font-medium text-foreground">Применять ко всем агентам</span>
            <span class="block text-xs text-muted-foreground">
              Агенты получают эти правила при подключении и в подсказках инструментов.
            </span>
          </span>
        </label>

        <Textarea
          v-model="rulesText"
          :rows="14"
          :disabled="!canEditRules"
          spellcheck="false"
          class="font-mono text-xs leading-relaxed"
          aria-label="Текст правил оформления"
        />

        <div class="flex flex-wrap items-center gap-2">
          <Button type="button" variant="default" size="sm" :disabled="!canEditRules || !rulesChanged || savingRules" @click="saveRules">
            Сохранить
          </Button>
          <Button type="button" variant="outline" size="sm" :disabled="!canEditRules || savingRules" @click="resetRules">
            Вернуть умолчание
          </Button>
          <span class="text-xs text-muted-foreground">
            <template v-if="rules.updatedAt">Изменены {{ formatDate(rules.updatedAt) }}.</template>
            <template v-else>Действуют правила по умолчанию.</template>
          </span>
        </div>
      </CardContent>
    </Card>
  </template>

  <div v-else class="grid min-w-0 items-start gap-4" :class="{ 'xl:grid-cols-[minmax(0,1fr)_340px]': !denied }">
    <div class="flex min-w-0 flex-col gap-4">
      <!-- URL эндпоинта -->
      <Card v-if="!denied">
        <CardHeader class="flex flex-row items-center gap-2 space-y-0">
          <Plug class="size-5 text-primary" />
          <CardTitle class="text-base">Адрес MCP-сервера</CardTitle>
        </CardHeader>
        <CardContent class="flex flex-col gap-2">
          <p class="text-sm text-muted-foreground">
            Скопируйте этот адрес в настройки MCP вашего приложения.
          </p>
          <div class="flex items-center gap-2">
            <Input :model-value="mcpUrl" aria-label="Адрес MCP-сервера" readonly class="h-9 font-mono text-sm" />
            <Button type="button" variant="outline" size="sm" class="shrink-0" @click="copyText(mcpUrl, 'URL')">
              <Copy class="size-4" /> Копировать
            </Button>
          </div>
        </CardContent>
      </Card>

      <!-- Свежесозданный токен (один раз) -->
      <Card v-if="freshToken" role="status" class="border-status-warning-border bg-status-warning-bg">
        <CardHeader class="flex flex-row items-center gap-2 space-y-0">
          <AlertTriangle class="size-5 text-status-warning-fg" />
          <CardTitle class="text-base">Токен ключа «{{ freshToken.name }}»</CardTitle>
        </CardHeader>
        <CardContent class="flex flex-col gap-2">
          <p class="text-sm text-status-warning-fg">
            Скопируйте токен сейчас — он показывается <strong>один раз</strong> и больше не будет доступен.
            Ключ действует до {{ formatKeyDate(freshToken.expiresAt) }}.
            Роль «{{ roleLabel(freshToken.roleLimit) }}», выбрано инструментов — {{ freshToken.allowedTools.length }}.
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <Input :model-value="freshToken.token" :type="revealToken ? 'text' : 'password'" aria-label="Одноразовый показ токена" readonly autocomplete="off" class="h-9 min-w-[160px] flex-1 font-mono text-sm" />
            <Button type="button" variant="outline" size="sm" :aria-pressed="revealToken" @click="revealToken = !revealToken">
              {{ revealToken ? 'Скрыть токен' : 'Показать токен' }}
            </Button>
            <Button type="button" variant="default" size="sm" class="shrink-0" @click="copyText(freshToken.token, 'Токен')">
              <Copy class="size-4" /> Копировать
            </Button>
          </div>
          <div>
            <Button type="button" variant="ghost" size="sm" @click="dismissFresh">Я сохранил токен</Button>
          </div>
        </CardContent>
      </Card>

      <!-- Список ключей -->
      <Card>
        <CardHeader class="flex flex-row items-center gap-2 space-y-0">
          <KeyRound class="size-5 text-primary" />
          <CardTitle class="text-base">Личные API-ключи</CardTitle>
        </CardHeader>
        <CardContent class="flex flex-col gap-4">
          <Banner v-if="denied" tone="info">
            Доступ к MCP ограничен. Обратитесь к администратору, чтобы получить разрешение.
            Вы можете отозвать старые ключи и посмотреть журнал.
            <template #actions>
              <Button type="button" variant="outline" size="xs" @click="loadTools">Проверить доступ</Button>
            </template>
          </Banner>
          <template v-else>
            <!-- создание: имя + обязательный срок -->
            <div class="flex flex-wrap gap-2">
              <Input
                v-model="newKeyName"
                aria-label="Название ключа"
                :maxlength="200"
                :disabled="creating"
                placeholder="Название ключа (напр. Claude Desktop)"
                class="h-9 min-w-[160px] flex-1"
                @keyup.enter="createKey"
              />
              <KeyTtlPicker v-model:choice="newKeyTtl" v-model:date="newKeyDate" id-prefix="mcp-new" :disabled="creating" />
              <Button type="button" variant="default" size="sm" class="shrink-0" :disabled="!canCreateKey" @click="createKey">
                <Plus class="size-4" /> Создать ключ
              </Button>
            </div>
            <div class="flex flex-wrap items-center gap-2 text-sm">
              <span>Роль нового ключа</span>
              <Select
                :model-value="newKeyRoleLimit"
                :disabled="creating"
                @update:model-value="newKeyRoleLimit = $event === 'admin' ? 'admin' : 'member'"
              >
                <SelectTrigger class="h-9 w-44" aria-label="Роль нового ключа">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="member">Участник</SelectItem>
                  <SelectItem v-if="canChooseAdmin" value="admin">Администратор</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Banner v-if="toolsError" tone="danger">
              {{ toolsError }}
              <template #actions>
                <Button type="button" variant="outline" size="xs" @click="loadTools">Повторить</Button>
              </template>
            </Banner>
            <details v-else class="rounded-md border p-3">
              <summary class="cursor-pointer text-sm font-medium">Разрешённые инструменты · {{ selectedTools.length }} из {{ keyTools.length }}</summary>
              <p class="mt-2 text-xs text-muted-foreground">Список ограничивает действия ключа. Выбранная роль и права на записи продолжают действовать.</p>
              <ButtonGroup :attached="false" aria-label="Быстрый выбор инструментов" class="my-2 flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" :disabled="creating || !toolsLoaded" @click="selectedTools=defaultKeyTools(keyTools)">Только чтение</Button>
                <Button type="button" size="sm" variant="outline" :disabled="creating || !toolsLoaded" @click="selectedTools=keyTools.map(t => t.name)">Все текущие</Button>
                <Button type="button" size="sm" variant="ghost" :disabled="creating || !toolsLoaded" @click="selectedTools=[]">Снять все</Button>
              </ButtonGroup>
              <p class="mb-2 text-xs text-muted-foreground">Разрешайте только необходимые действия. Инструменты почты дают агенту доступ к вашей переписке.</p>
              <KeyToolPicker v-model="selectedTools" :tools="keyTools" :disabled="creating" />
            </details>
            <p v-if="toolsAvailable && !selectedTools.length" role="status" class="text-xs text-status-warning-fg">
              Для создания ключа выберите хотя бы одно действие в разделе «Разрешённые инструменты».
            </p>
            <p class="-mt-2 text-xs text-muted-foreground">
              Ключ можно продлить. За 7 дней до окончания срока придёт уведомление.
            </p>
          </template>
          <Banner v-if="error" tone="danger">
            Не удалось загрузить список ключей. {{ error }}
            <template #actions>
              <Button type="button" variant="outline" size="xs" @click="loadKeys">Повторить</Button>
            </template>
          </Banner>
          <!-- таблица ключей -->
          <ul class="flex flex-col divide-y">
            <li v-for="k in keys" :key="k.id" class="flex flex-col gap-2 py-2.5">
              <div class="flex flex-wrap items-center gap-3">
                <div class="min-w-0 flex-1 basis-56">
                  <div class="truncate text-sm font-medium text-foreground">№{{ k.id }} · {{ k.name }}</div>
                  <div class="text-xs text-muted-foreground">
                    Создан {{ formatDate(k.createdAt) }} · Использован {{ formatDate(k.lastUsedAt) }}
                  </div>
                  <div class="text-xs" :class="expiryClass(k.expiryState)">
                    {{ expiryLabel(k.expiresAt, k.expiryState) }}
                  </div>
                  <p class="text-xs text-muted-foreground">{{ roleLabel(k.roleLimit) }} · {{ toolsSummary(k) }}</p>
                </div>
                <ButtonGroup :attached="false" class="min-w-0 flex-wrap gap-1" :aria-label="`Действия с ключом ${k.name}`">
                  <Button
                    v-if="toolsAvailable && toolsEditId !== k.id"
                    type="button"
                    variant="ghost" size="sm" class="shrink-0"
                    @click="startToolsEdit(k)"
                  >
                    <Wrench class="size-4" /> Инструменты
                  </Button>
                  <Button
                    v-if="toolsAvailable && extendingId !== k.id"
                    type="button"
                    variant="ghost" size="sm" class="shrink-0"
                    @click="startExtend(k)"
                  >
                    <CalendarClock class="size-4" /> Продлить
                  </Button>
                  <Button
                    type="button"
                    variant="destructive-soft" size="sm"
                    class="shrink-0"
                    @click="revokeKey(k)"
                  >
                    <Trash2 class="size-4" /> Отозвать
                  </Button>
                </ButtonGroup>
              </div>
              <!-- продление: срок считается от сегодняшнего дня -->
              <div v-if="toolsAvailable && extendingId === k.id" class="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2">
                <span class="text-xs text-muted-foreground">Продлить с сегодняшнего дня на</span>
                <KeyTtlPicker v-model:choice="extendTtl" v-model:date="extendDate" :id-prefix="`mcp-ext-${k.id}`" :disabled="extending" />
                <Button type="button" variant="default" size="sm" :disabled="!extendBody || extending" @click="extendKey(k)">Продлить</Button>
                <Button type="button" variant="ghost" size="sm" :disabled="extending" @click="extendingId = null">Отмена</Button>
              </div>
              <!-- инструменты выданного ключа: токен прежний, меняется только список -->
              <div
                v-if="toolsAvailable && toolsEditId === k.id"
                role="group"
                :aria-label="`Инструменты ключа «${k.name}»`"
                :data-key-tools="k.id"
                class="flex flex-col gap-2 rounded-md border bg-muted/30 p-2"
              >
                <p class="text-xs text-muted-foreground">
                  Выбрано {{ toolsEditSelected.length }} из {{ keyTools.length }}. Токен останется прежним.
                  <template v-if="k.allowedTools == null">После сохранения у ключа будет явный список разрешений.</template>
                  <template v-else-if="k.allowedTools.length > currentKeyTools(k.allowedTools, keyTools).length">После сохранения заблокированные администратором инструменты исчезнут из списка ключа.</template>
                </p>
                <KeyToolPicker v-model="toolsEditSelected" :tools="keyTools" :disabled="savingTools" />
                <div class="flex flex-wrap gap-2">
                  <Button type="button" variant="default" size="sm" :disabled="!canSaveTools" @click="saveKeyTools(k)">Сохранить</Button>
                  <Button type="button" variant="ghost" size="sm" :disabled="savingTools" @click="toolsEditId = null">Отмена</Button>
                </div>
              </div>
            </li>
            <li v-if="!keys.length && !loading && !error" class="py-8 text-center text-sm text-muted-foreground">
              Ключей пока нет.<template v-if="toolsAvailable"> Создайте первый, чтобы подключить приложение.</template>
            </li>
          </ul>
        </CardContent>
      </Card>

      <McpActionHistory :api-key-id="historyKey === 'all' ? undefined : Number(historyKey)">
        <template #filters>
          <Select v-if="keys.length" v-model="historyKey">
            <SelectTrigger class="h-8 w-40" aria-label="Ключ в журнале">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Все ключи</SelectItem>
              <SelectItem v-for="key in keys" :key="key.id" :value="String(key.id)">Ключ №{{ key.id }}</SelectItem>
            </SelectContent>
          </Select>
        </template>
      </McpActionHistory>
    </div>

    <Card v-if="!denied" class="min-w-0">
      <CardHeader>
        <CardTitle class="text-base">Как подключить агента</CardTitle>
      </CardHeader>
      <CardContent class="space-y-4 text-sm text-muted-foreground">
        <p>Используйте только согласованные с организацией приложения. Ответы сервера могут содержать рабочие данные.</p>
        <div>
          <h3 class="font-medium text-foreground">1. Создайте отдельный ключ</h3>
          <p>Укажите название приложения и срок. Для начала выберите только нужные инструменты чтения. Агент действует от вашего имени в пределах ваших прав и ограничений организации.</p>
        </div>
        <div class="space-y-2">
          <h3 class="font-medium text-foreground">2. Настройте приложение</h3>
          <p>Требуется MCP-клиент с поддержкой POST по HTTP, JSON-RPC 2.0 и Bearer-токена. Храните токен в защищённых настройках. Не вставляйте его в чат или адрес сервера.</p>
          <details>
            <summary class="cursor-pointer font-medium text-foreground">Codex</summary>
            <p class="mt-1">Задайте секрет TEAMERP_MCP_TOKEN в окружении приложения. Добавьте в config.toml и перезапустите клиент.</p>
            <pre class="mt-2 overflow-x-auto rounded-md border bg-muted p-2 text-xs text-foreground">{{ `[mcp_servers.teamerp]
url = "${mcpUrl}"
bearer_token_env_var = "TEAMERP_MCP_TOKEN"` }}</pre>
          </details>
          <details>
            <summary class="cursor-pointer font-medium text-foreground">Claude Code, Cursor и другие клиенты</summary>
            <p class="mt-1">В настройках MCP добавьте HTTP-сервер с адресом Team ERP. Укажите секрет в заголовке авторизации через защищённую настройку клиента.</p>
            <code class="mt-1 block break-all text-xs text-foreground">Authorization: Bearer &lt;токен&gt;</code>
          </details>
          <details>
            <summary class="cursor-pointer font-medium text-foreground">ChatGPT в браузере</summary>
            <p class="mt-1">Без поддержки Bearer-токена напрямую подключиться нельзя. Попросите администратора предоставить адрес одобренного OAuth-шлюза и подключите его как приложение MCP. Не отключайте авторизацию.</p>
          </details>
        </div>
        <div>
          <h3 class="font-medium text-foreground">3. Проверьте подключение</h3>
          <p>Обновите список инструментов в клиенте. Запустите разрешённое действие чтения и обновите журнал на этой странице.</p>
        </div>
      </CardContent>
    </Card>
  </div>
</template>
