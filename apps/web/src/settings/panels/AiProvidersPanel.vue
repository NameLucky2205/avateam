<script setup lang="ts">
// Настройки → ИИ: реестр провайдеров моделей (#784).
//
// Раньше модель задавалась только в окружении сервера, и сменить её мог лишь
// тот, у кого есть доступ к серверу. Здесь владелец и администратор добавляют
// YAR_ERP, Pantheon и внешние модели, выбирают модель по умолчанию и проверяют
// связь. Ключ сервер наружу не отдаёт: видно только «задан / не задан».
import { computed, onMounted, ref } from 'vue';
import { req } from '../../http';
import { confirmAction } from '@/lib/action-help';
import { toast } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { t } from '@/i18n';

type Kind = 'yar' | 'pantheon' | 'openai-compatible' | 'openai' | 'anthropic';

interface ProviderParams {
  temperature?: number;
  max_tokens?: number;
  timeout?: number;
  enable_thinking?: boolean;
  tool_mode?: 'native' | 'text';
  context_tokens?: number;
}

interface Provider {
  id: number;
  name: string;
  kind: Kind;
  baseUrl: string;
  model: string;
  keySet: boolean;
  params: ProviderParams;
  isExternal: boolean;
  enabled: boolean;
  isDefault: boolean;
  fromEnv: boolean;
}

interface AgentBinding { id: number; name: string; providerId: number | null }

interface TestResult {
  ok: boolean;
  modelId: string | null;
  modelListed: boolean | null;
  modelsStatus: number | null;
  chatStatus: number | null;
  toolCalling: boolean | null;
  toolMode: 'native' | 'text' | null;
  latencyMs: number | null;
  error: string | null;
}

interface Draft {
  name: string;
  kind: Kind;
  baseUrl: string;
  model: string;
  apiKey: string;
  temperature: string;
  maxTokens: string;
  contextTokens?: number;
  timeout: string;
  enableThinking: boolean;
  toolMode: 'native' | 'text';
  isExternal: boolean;
  enabled: boolean;
}

const KINDS: Array<{ value: Kind; label: string; baseUrl: string; external: boolean }> = [
  { value: 'yar', label: 'YAR_ERP', baseUrl: '', external: false },
  { value: 'pantheon', label: 'Pantheon', baseUrl: '', external: false },
  { value: 'openai-compatible', label: /* i18n-ignore */ 'OpenAI-совместимый', baseUrl: '', external: false },
  { value: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', external: true },
  { value: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', external: true },
];

const providers = ref<Provider[]>([]);
const agents = ref<AgentBinding[]>([]);
const loading = ref(false);
const busy = ref(false);
const editing = ref<number | 'new' | null>(null);
const draft = ref<Draft>(emptyDraft());
const testing = ref<number | null>(null);
const results = ref<Record<number, TestResult>>({});

const kindLabel = (k: Kind): string => t(KINDS.find((x) => x.value === k)?.label ?? k);
const providerName = (id: number | null): string => providers.value.find((p) => p.id === id)?.name ?? '';

function emptyDraft(): Draft {
  return {
    name: '', kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', apiKey: '', temperature: '', maxTokens: '', timeout: '',
    enableThinking: false, toolMode: 'native', isExternal: true, enabled: true,
  };
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    [providers.value, agents.value] = await Promise.all([
      req<Provider[]>('/api/ai/providers'),
      req<AgentBinding[]>('/api/ai/providers/agents'),
    ]);
  } catch (e) {
    toast.error(message(e));
  } finally {
    loading.value = false;
  }
}
onMounted(load);

function startCreate(): void {
  editing.value = 'new';
  draft.value = emptyDraft();
}

function startEdit(p: Provider): void {
  editing.value = p.id;
  draft.value = {
    name: p.name, kind: p.kind, baseUrl: p.baseUrl, model: p.model, apiKey: '',
    temperature: p.params.temperature !== undefined ? String(p.params.temperature) : '',
    maxTokens: p.params.max_tokens !== undefined ? String(p.params.max_tokens) : '',
    ...(p.params.context_tokens !== undefined ? { contextTokens: p.params.context_tokens } : {}),
    timeout: p.params.timeout !== undefined ? String(p.params.timeout) : '',
    enableThinking: p.params.enable_thinking === true,
    toolMode: p.params.tool_mode ?? 'native',
    isExternal: p.isExternal,
    enabled: p.enabled,
  };
}

function setKind(value: unknown): void {
  const next = KINDS.find((x) => x.value === value);
  if (!next) return;
  const prev = KINDS.find((x) => x.value === draft.value.kind);
  draft.value.kind = next.value;
  onKindChange(prev?.baseUrl ?? '');
}

function onKindChange(prevDefaultBaseUrl = ''): void {
  const k = KINDS.find((x) => x.value === draft.value.kind);
  if (!k) return;
  if (!draft.value.baseUrl || draft.value.baseUrl === prevDefaultBaseUrl) {
    draft.value.baseUrl = k.baseUrl;
  }
  draft.value.isExternal = k.external;
  if (draft.value.kind === 'pantheon') draft.value.toolMode = 'text';
}

function paramsOf(d: Draft): ProviderParams {
  const params: ProviderParams = { enable_thinking: d.enableThinking, tool_mode: d.toolMode };
  if (d.temperature.trim() !== '') params.temperature = Number(d.temperature);
  if (d.maxTokens.trim() !== '') params.max_tokens = Number(d.maxTokens);
  if (d.timeout.trim() !== '') params.timeout = Number(d.timeout);
  if (d.contextTokens !== undefined) params.context_tokens = d.contextTokens;
  return params;
}

async function save(): Promise<void> {
  busy.value = true;
  try {
    const d = draft.value;
    const body: Record<string, unknown> = {
      name: d.name, kind: d.kind, baseUrl: d.baseUrl, model: d.model, params: paramsOf(d),
      isExternal: d.isExternal, enabled: d.enabled,
    };
    // Пустой ключ при изменении — «не менять»: сервер его не отдаёт, показать нечего.
    if (d.apiKey.trim()) body.apiKey = d.apiKey.trim();
    if (editing.value === 'new') {
      await req('/api/ai/providers', { method: 'POST', body: JSON.stringify(body) });
      toast.success(t('Провайдер добавлен'));
    } else if (editing.value !== null) {
      await req(`/api/ai/providers/${editing.value}`, { method: 'PATCH', body: JSON.stringify(body) });
      toast.success(t('Провайдер сохранён'));
    }
    editing.value = null;
    await load();
  } catch (e) {
    toast.error(message(e));
  } finally {
    busy.value = false;
  }
}

async function patch(p: Provider, body: Record<string, unknown>, done: string): Promise<void> {
  try {
    await req(`/api/ai/providers/${p.id}`, { method: 'PATCH', body: JSON.stringify(body) });
    toast.success(done);
    await load();
  } catch (e) {
    toast.error(message(e));
  }
}

async function makeDefault(p: Provider): Promise<void> {
  await patch(p, { isDefault: true, enabled: true }, t('Провайдер по умолчанию: {v0}', { v0: p.name }));
}

async function toggleEnabled(p: Provider): Promise<void> {
  if (p.enabled) {
    const ok = await confirmAction(
      t('Выключить провайдера «{v0}»?', { v0: p.name }),
      {
        effect: t('Ассистент и агенты перестанут обращаться к этой модели. Если она была по умолчанию, будет использован следующий доступный вариант.'),
        scope: t('Провайдер {v0}, модель {v1}.', { v0: p.name, v1: p.model }),
        undo: t('Нажмите «Включить» у этого провайдера.'),
      },
      { confirmLabel: t('Выключить') },
    );
    if (!ok) return;
  }
  await patch(p, { enabled: !p.enabled }, p.enabled ? t('Провайдер выключен') : t('Провайдер включён'));
}

async function remove(p: Provider): Promise<void> {
  const ok = await confirmAction(
    t('Удалить провайдера «{v0}»?', { v0: p.name }),
    {
      effect: t('Провайдер и его ключ будут удалены. Агенты, привязанные к нему, перейдут на провайдера по умолчанию.'),
      scope: t('Провайдер {v0}, модель {v1}.', { v0: p.name, v1: p.model }),
      undo: t('Отменить удаление нельзя — провайдера придётся добавить заново.'),
    },
    { destructive: true, confirmLabel: t('Удалить') },
  );
  if (!ok) return;
  try {
    await req(`/api/ai/providers/${p.id}`, { method: 'DELETE' });
    toast.success(t('Провайдер удалён'));
    await load();
  } catch (e) {
    toast.error(message(e));
  }
}

async function clearKey(p: Provider): Promise<void> {
  await patch(p, { apiKey: null }, t('Ключ снят'));
}

async function test(p: Provider): Promise<void> {
  testing.value = p.id;
  try {
    results.value = { ...results.value, [p.id]: await req<TestResult>(`/api/ai/providers/${p.id}/test`, { method: 'POST' }) };
  } catch (e) {
    toast.error(message(e));
  } finally {
    testing.value = null;
  }
}

function resultText(r: TestResult): string {
  if (!r.ok) return r.error ?? t('Связи нет');
  const tools = r.toolCalling
    ? (r.toolMode === 'text' ? t('вызов инструментов текстом') : t('вызов инструментов поддерживается'))
    : t('вызов инструментов не обнаружен');
  return t('Связь есть. Модель: {v0}. {v1}. Задержка: {v2} мс.', { v0: r.modelId ?? '—', v1: tools, v2: r.latencyMs ?? '—' });
}

async function bindAgent(agent: AgentBinding, value: string): Promise<void> {
  try {
    await req(`/api/ai/providers/agents/${agent.id}`, {
      method: 'PUT',
      body: JSON.stringify({ providerId: value ? Number(value) : null }),
    });
    toast.success(t('Провайдер агента сохранён'));
    await load();
  } catch (e) {
    toast.error(message(e));
  }
}

const hasDefault = computed(() => providers.value.some((p) => p.isDefault && p.enabled));
</script>

<template>
  <div class="space-y-6 text-sm" data-test="ai-providers">
    <section class="space-y-2">
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="mr-2 font-medium">{{ t('Провайдеры ИИ') }}</h3>
        <span class="flex-1"></span>
        <Button variant="outline" size="sm" :disabled="loading" @click="load">{{ t('Обновить') }}</Button>
        <Button size="sm" data-test="ai-provider-add" @click="startCreate">{{ t('Добавить провайдера') }}</Button>
      </div>
      <p class="text-xs text-muted-foreground">
        {{ t('Модель по умолчанию отвечает в ассистенте. Отдельному ИИ-агенту можно назначить своего провайдера. Изменения действуют сразу, без перезапуска.') }}
      </p>
      <p v-if="!hasDefault && providers.length" class="text-xs text-muted-foreground">
        {{ t('Провайдер по умолчанию не выбран — используется модель из окружения сервера.') }}
      </p>
      <div v-if="!providers.length && !loading" class="text-muted-foreground">{{ t('Провайдеров пока нет.') }}</div>

      <form v-if="editing === 'new'" class="grid gap-2 rounded-md border border-border p-3 sm:grid-cols-2" data-test="ai-provider-form" @submit.prevent="save">
        <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Название') }}</span>
          <Input v-model="draft.name" /></label>
        <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Вид') }}</span>
          <Select :model-value="draft.kind" @update:model-value="setKind($event)">
            <SelectTrigger class="h-9 w-full" :aria-label="t('Вид')"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="k in KINDS" :key="k.value" :value="k.value">{{ t(k.label) }}</SelectItem>
            </SelectContent>
          </Select></label>
        <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Адрес (base URL)') }}</span>
          <Input v-model="draft.baseUrl" placeholder="https://api.openai.com/v1" /></label>
        <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Модель') }}</span>
          <Input v-model="draft.model" /></label>
        <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Ключ API') }}</span>
          <Input v-model="draft.apiKey" type="password" autocomplete="off" /></label>
        <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Температура (0..2)') }}</span>
          <Input v-model="draft.temperature" inputmode="decimal" /></label>
        <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Максимум токенов ответа') }}</span>
          <Input v-model="draft.maxTokens" inputmode="numeric" /></label>
        <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Таймаут, мс') }}</span>
          <Input v-model="draft.timeout" inputmode="numeric" /></label>
        <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Вызов инструментов') }}</span>
          <Select :model-value="draft.toolMode" @update:model-value="draft.toolMode = $event === 'text' ? 'text' : 'native'">
            <SelectTrigger class="h-9 w-full" :aria-label="t('Вызов инструментов')"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="native">{{ t('Структурный (tool_calls)') }}</SelectItem>
              <SelectItem value="text">{{ t('Текстом в ответе') }}</SelectItem>
            </SelectContent>
          </Select></label>
        <div class="flex flex-col justify-end gap-2">
          <label class="flex items-center gap-2"><Checkbox :model-value="draft.enableThinking" @update:model-value="draft.enableThinking = $event === true" /> {{ t('Разрешить рассуждения модели') }}</label>
          <label class="flex items-center gap-2"><Checkbox :model-value="draft.isExternal" @update:model-value="draft.isExternal = $event === true" /> {{ t('Внешний провайдер: данные уходят наружу') }}</label>
        </div>
        <div class="flex gap-2 sm:col-span-2">
          <Button type="submit" size="sm" :disabled="busy">{{ t('Сохранить') }}</Button>
          <Button type="button" variant="ghost" size="sm" @click="editing = null">{{ t('Отмена') }}</Button>
        </div>
      </form>

      <div v-for="p in providers" :key="p.id" class="rounded-md border border-border p-3" :data-test="'ai-provider-' + p.id">
        <template v-if="editing !== p.id">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-medium">{{ p.name }}</span>
            <Badge variant="outline">{{ kindLabel(p.kind) }}</Badge>
            <Badge v-if="p.isExternal" variant="soft-warning" :title="t('Данные уходят внешнему провайдеру')">{{ t('внешний') }}</Badge>
            <Badge v-if="p.isDefault" variant="soft-success">{{ t('по умолчанию') }}</Badge>
            <Badge v-if="!p.enabled" variant="soft-neutral">{{ t('выключен') }}</Badge>
            <Badge v-if="p.fromEnv" variant="soft-neutral">{{ t('из окружения сервера') }}</Badge>
            <span class="flex-1"></span>
            <Button variant="outline" size="sm" :disabled="testing === p.id" data-test="ai-provider-test" @click="test(p)">{{ t('Проверить связь') }}</Button>
            <Button v-if="!p.isDefault" variant="ghost" size="sm" @click="makeDefault(p)">{{ t('Сделать по умолчанию') }}</Button>
            <Button variant="ghost" size="sm" @click="toggleEnabled(p)">{{ p.enabled ? t('Выключить') : t('Включить') }}</Button>
            <Button variant="outline" size="sm" @click="startEdit(p)">{{ t('Изменить') }}</Button>
            <Button variant="destructive-soft" size="sm" @click="remove(p)">{{ t('Удалить') }}</Button>
          </div>
          <div class="mt-1 flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span class="font-mono">{{ p.baseUrl }}</span>
            <span>{{ t('модель') }} <span class="font-mono">{{ p.model }}</span></span>
            <span>{{ t('ключ') }}: {{ p.keySet ? t('задан') : t('не задан') }}
              <Button v-if="p.keySet" type="button" variant="link" size="xs" class="h-auto min-h-6 px-1 py-0 align-baseline text-xs font-normal text-muted-foreground underline hover:text-foreground" @click="clearKey(p)">{{ t('снять') }}</Button></span>
          </div>
          <p v-if="results[p.id]" class="mt-2 text-xs" :class="results[p.id]?.ok ? 'text-status-success-fg' : 'text-destructive'" data-test="ai-provider-test-result">
            {{ resultText(results[p.id]!) }}
          </p>
        </template>
        <form v-else class="grid gap-2 sm:grid-cols-2" data-test="ai-provider-form" @submit.prevent="save">
          <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Название') }}</span>
            <Input v-model="draft.name" /></label>
          <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Вид') }}</span>
            <Select :model-value="draft.kind" @update:model-value="setKind($event)">
              <SelectTrigger class="h-9 w-full" :aria-label="t('Вид')"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem v-for="k in KINDS" :key="k.value" :value="k.value">{{ t(k.label) }}</SelectItem>
              </SelectContent>
            </Select></label>
          <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Адрес (base URL)') }}</span>
            <Input v-model="draft.baseUrl" /></label>
          <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Модель') }}</span>
            <Input v-model="draft.model" /></label>
          <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Ключ API — пусто: не менять') }}</span>
            <Input v-model="draft.apiKey" type="password" autocomplete="off" /></label>
          <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Температура (0..2)') }}</span>
            <Input v-model="draft.temperature" inputmode="decimal" /></label>
          <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Максимум токенов ответа') }}</span>
            <Input v-model="draft.maxTokens" inputmode="numeric" /></label>
          <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Таймаут, мс') }}</span>
            <Input v-model="draft.timeout" inputmode="numeric" /></label>
          <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Вызов инструментов') }}</span>
            <Select :model-value="draft.toolMode" @update:model-value="draft.toolMode = $event === 'text' ? 'text' : 'native'">
              <SelectTrigger class="h-9 w-full" :aria-label="t('Вызов инструментов')"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="native">{{ t('Структурный (tool_calls)') }}</SelectItem>
                <SelectItem value="text">{{ t('Текстом в ответе') }}</SelectItem>
              </SelectContent>
            </Select></label>
          <div class="flex flex-col justify-end gap-2">
            <label class="flex items-center gap-2"><Checkbox :model-value="draft.enableThinking" @update:model-value="draft.enableThinking = $event === true" /> {{ t('Разрешить рассуждения модели') }}</label>
            <label class="flex items-center gap-2"><Checkbox :model-value="draft.isExternal" @update:model-value="draft.isExternal = $event === true" /> {{ t('Внешний провайдер: данные уходят наружу') }}</label>
          </div>
          <div class="flex gap-2 sm:col-span-2">
            <Button type="submit" size="sm" :disabled="busy">{{ t('Сохранить') }}</Button>
            <Button type="button" variant="ghost" size="sm" @click="editing = null">{{ t('Отмена') }}</Button>
          </div>
        </form>
      </div>
    </section>

    <section v-if="agents.length" class="space-y-2">
      <h3 class="font-medium">{{ t('Провайдер ИИ-агента') }}</h3>
      <p class="text-xs text-muted-foreground">{{ t('Без выбора агент работает через провайдера по умолчанию.') }}</p>
      <div v-for="a in agents" :key="a.id" class="flex flex-wrap items-center gap-2">
        <span class="min-w-40">{{ a.name }}</span>
        <Select :model-value="a.providerId == null ? 'default' : String(a.providerId)" @update:model-value="bindAgent(a, $event === 'default' ? '' : String($event ?? ''))">
          <SelectTrigger class="h-9 min-w-56" :aria-label="t('Провайдер агента') + ' ' + a.name"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="default">{{ t('По умолчанию') }}{{ providerName(providers.find((p) => p.isDefault)?.id ?? null) ? ': ' + providerName(providers.find((p) => p.isDefault)?.id ?? null) : '' }}</SelectItem>
            <SelectItem v-for="p in providers" :key="p.id" :value="String(p.id)">{{ p.name }}</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </section>
  </div>
</template>
