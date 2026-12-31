<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
import { computed, onMounted, ref } from 'vue';
import { api, type AiAgent, type AiAgentDetail, type AiRunResult } from '../api';
import { cn } from '@/lib/utils';
import { toast } from '@/components/ui/sonner';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Plus, Trash2, Bot, Sparkles, Send, BookOpen, Loader2, Wrench } from '@/components/icons';
import { t } from '@/i18n';

// Провайдеры ИИ. Пустое значение в базе — провайдер по умолчанию; «Мок» — только офлайн-заглушка (#626).
const PROVIDERS: { value: string; label: string }[] = [
  { value: 'default', label: t('По умолчанию') },
  { value: 'mock', label: t('Мок (офлайн-заглушка)') },
  { value: 'openai', label: 'OpenAI' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'openai-compatible', label: t('OpenAI-совместимый') },
];

function providerLabel(value: string): string {
  return PROVIDERS.find((p) => p.value === value)?.label ?? value;
}

// --- состояние списка / выбора ---
const agents = ref<AiAgent[]>([]);
const selectedId = ref<number | null>(null);
const detail = ref<AiAgentDetail | null>(null);
const newAgentName = ref('');
const error = ref('');
const loadingList = ref(false);
const loadingDetail = ref(false);

// --- форма настроек выбранного агента (локальная копия, иммутабельные правки) ---
const form = ref({ name: '', systemPrompt: '', model: '', temperature: 0.7, provider: 'default', toolsEnabled: false });
const saving = ref(false);

// --- база знаний: форма добавления источника ---
const newSource = ref({ title: '', content: '' });
const addingSource = ref(false);

// --- тест-площадка ---
const testPrompt = ref('');
const running = ref(false);
const runResult = ref<AiRunResult | null>(null);

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}

const selectedAgent = computed(() => agents.value.find((a) => a.id === selectedId.value) ?? null);

function agentRowClass(isActive: boolean): string {
  return cn(
    'flex items-center gap-2 rounded-lg px-3 py-2 cursor-pointer transition-colors',
    isActive ? 'bg-primary/10 ring-1 ring-primary/30' : 'hover:bg-muted',
  );
}

// краткая выжимка содержимого источника для списка
function excerpt(content: string, max = 120): string {
  const flat = content.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

async function loadAgents(): Promise<void> {
  loadingList.value = true; error.value = '';
  try {
    agents.value = await api.aiAgents();
    if (selectedId.value == null && agents.value[0]) {
      await selectAgent(agents.value[0].id);
    } else if (selectedId.value != null && !agents.value.some((a) => a.id === selectedId.value)) {
      selectedId.value = null;
      detail.value = null;
    }
  } catch (e) { error.value = message(e); }
  finally { loadingList.value = false; }
}

async function loadDetail(): Promise<void> {
  if (selectedId.value == null) { detail.value = null; return; }
  loadingDetail.value = true;
  try {
    const d = await api.aiAgent(selectedId.value);
    detail.value = d;
    form.value = {
      name: d.name,
      systemPrompt: d.systemPrompt,
      model: d.model ?? '',
      temperature: d.temperature,
      provider: d.provider ?? 'default',
      toolsEnabled: d.toolsEnabled,
    };
  } catch (e) { toast.error(message(e)); }
  finally { loadingDetail.value = false; }
}

async function selectAgent(id: number): Promise<void> {
  selectedId.value = id;
  runResult.value = null;
  testPrompt.value = '';
  await loadDetail();
}

async function createAgent(): Promise<void> {
  const name = newAgentName.value.trim();
  if (!name) return;
  try {
    const created = await api.createAiAgent({ name });
    newAgentName.value = '';
    await loadAgents();
    await selectAgent(created.id);
    toast.success(t('Агент «{v0}» создан', { v0: created.name }));
  } catch (e) { toast.error(message(e)); }
}

async function removeAgent(): Promise<void> {
  if (!selectedAgent.value) return;
  if (!(await confirmAction(t('Удалить агента «{v0}»? База знаний агента будет удалена.', { v0: selectedAgent.value.name }), {'effect': t('Агент и его база знаний будут удалены.'), 'scope': t('Выбранный агент.'), 'undo': t('Восстановления нет; сохраните нужные инструкции и материалы заранее.')}))) return;
  const name = selectedAgent.value.name;
  try {
    await api.deleteAiAgent(selectedAgent.value.id);
    selectedId.value = null;
    detail.value = null;
    runResult.value = null;
    await loadAgents();
    toast.success(t('Агент «{v0}» удалён', { v0: name }));
  } catch (e) { toast.error(message(e)); }
}

// нормализуем температуру в диапазон 0..1
function clampTemp(v: number): number {
  if (Number.isNaN(v)) return 0;
  return Math.min(1, Math.max(0, v));
}

async function saveSettings(): Promise<void> {
  if (selectedId.value == null || saving.value) return;
  const name = form.value.name.trim();
  if (!name) { toast.error(t('Имя агента не может быть пустым')); return; }
  saving.value = true;
  try {
    await api.updateAiAgent(selectedId.value, {
      name,
      systemPrompt: form.value.systemPrompt,
      model: form.value.model.trim() ? form.value.model.trim() : null,
      temperature: clampTemp(Number(form.value.temperature)),
      provider: form.value.provider === 'default' ? null : form.value.provider,
      toolsEnabled: form.value.toolsEnabled,
    });
    await Promise.all([loadAgents(), loadDetail()]);
    toast.success(t('Настройки агента сохранены'));
  } catch (e) { toast.error(message(e)); }
  finally { saving.value = false; }
}

async function addSource(): Promise<void> {
  if (selectedId.value == null || addingSource.value) return;
  const title = newSource.value.title.trim();
  const content = newSource.value.content.trim();
  if (!title || !content) { toast.error(t('Заполните заголовок и содержимое источника')); return; }
  addingSource.value = true;
  try {
    await api.addAiSource(selectedId.value, { title, content });
    newSource.value = { title: '', content: '' };
    await Promise.all([loadAgents(), loadDetail()]);
    toast.success(t('Источник добавлен в базу знаний'));
  } catch (e) { toast.error(message(e)); }
  finally { addingSource.value = false; }
}

async function removeSource(id: number): Promise<void> {
  const source = detail.value?.sources.find((s) => s.id === id);
  const label = source?.title ? ` «${source.title}»` : '';
  const ok = await confirmAction(
    t('Удалить источник{v0} из базы знаний?', { v0: label }),
    {
      effect: t('Источник будет удалён из базы знаний этого ИИ-агента.'),
      scope: t('Только выбранный источник; остальные источники и настройки агента не меняются.'),
      undo: t('Восстановления нет; сохраните текст источника заранее.'),
    },
    { destructive: true, confirmLabel: t('Удалить') },
  );
  if (!ok) return;
  try {
    await api.deleteAiSource(id);
    await Promise.all([loadAgents(), loadDetail()]);
    toast.success(t('Источник удалён'));
  } catch (e) { toast.error(message(e)); }
}

async function runAgent(): Promise<void> {
  if (selectedId.value == null || running.value) return;
  const prompt = testPrompt.value.trim();
  if (!prompt) { toast.error(t('Введите запрос для агента')); return; }
  running.value = true;
  runResult.value = null;
  try {
    runResult.value = await api.runAiAgent(selectedId.value, prompt);
  } catch (e) { toast.error(message(e)); }
  finally { running.value = false; }
}

onMounted(loadAgents);
</script>

<template>
  <Banner v-if="error" tone="danger">{{ error }}</Banner>

  <div v-else class="grid items-start gap-4 md:grid-cols-[300px_1fr]">
    <!-- список агентов -->
    <Card>
      <CardHeader class="flex flex-row items-center justify-between gap-2 space-y-0">
        <CardTitle class="flex items-center gap-2 text-base">
          <Bot class="size-4 text-primary" /> {{ t('ИИ-агенты') }} </CardTitle>
        <Badge variant="secondary">{{ agents.length }}</Badge>
      </CardHeader>
      <CardContent class="flex flex-col gap-3">
        <ul class="flex flex-col gap-1">
          <li
            v-for="a in agents" :key="a.id"
            :class="agentRowClass(a.id === selectedId)"
            role="button"
            tabindex="0"
            @keydown.enter.self.prevent="selectAgent(a.id)"
            @keydown.space.self.prevent="selectAgent(a.id)"
            :aria-pressed="a.id === selectedId"
            @click="selectAgent(a.id)"
          >
            <span class="flex-1 truncate text-sm" :class="a.id === selectedId ? 'font-medium text-foreground' : 'text-foreground'">{{ a.name }}</span>
            <Badge variant="secondary" class="font-normal" :title="t('Источников в базе знаний: {v0}', { v0: a.sourceCount })">
              <BookOpen class="size-3" /> {{ a.sourceCount }}
            </Badge>
          </li>
          <li v-if="!agents.length && !loadingList" class="px-3 py-8 text-center text-sm text-muted-foreground"> {{ t('Агентов пока нет') }} </li>
        </ul>

        <div class="flex gap-2 border-t pt-3">
          <Input v-model="newAgentName" :aria-label="t('Название нового агента')" :placeholder="t('Новый агент')" class="h-9" @keyup.enter="createAgent" />
          <Button size="default" class="shrink-0" :disabled="!newAgentName.trim()" @click="createAgent">
            <Plus class="size-4" /> {{ t('Создать') }}
          </Button>
        </div>
      </CardContent>
    </Card>

    <!-- настройки выбранного агента -->
    <div v-if="selectedAgent && detail" class="flex flex-col gap-4">
      <!-- Card: Настройки агента -->
      <Card>
        <CardHeader class="flex flex-row items-center justify-between gap-2 space-y-0">
          <div class="flex min-w-0 items-center gap-2">
            <Sparkles class="size-4 shrink-0 text-primary" />
            <CardTitle class="truncate text-base">{{ t('Настройки агента') }}</CardTitle>
            <span v-if="loadingDetail" class="text-xs text-muted-foreground">{{ t('· загрузка…') }}</span>
          </div>
          <Button variant="destructive" size="sm" class="shrink-0" @click="removeAgent">
            <Trash2 class="size-4" /> {{ t('Удалить') }} </Button>
        </CardHeader>
        <CardContent class="flex flex-col gap-4">
          <div class="flex flex-col gap-1.5">
            <Label>{{ t('Имя агента') }}</Label>
            <Input v-model="form.name" :placeholder="t('Например, Ассистент поддержки')" />
          </div>

          <div class="flex flex-col gap-1.5">
            <Label>{{ t('Системный промпт · роль агента') }}</Label>
            <Textarea
              v-model="form.systemPrompt"
              rows="6"
              class="min-h-32 font-mono text-[13px] leading-relaxed"
              :placeholder="t('Опишите роль и поведение агента. Например: «Ты — вежливый ассистент службы поддержки. Отвечай кратко, опираясь на базу знаний.»')"
            />
          </div>

          <div class="grid gap-4 sm:grid-cols-2">
            <div class="flex flex-col gap-1.5">
              <Label>{{ t('Провайдер ИИ') }}</Label>
              <Select :model-value="form.provider" @update:model-value="form.provider = String($event)">
                <SelectTrigger>
                  <SelectValue>{{ providerLabel(form.provider) }}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="p in PROVIDERS" :key="p.value" :value="p.value">{{ p.label }}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div class="flex flex-col gap-1.5">
              <Label>{{ t('Модель') }}</Label>
              <Input v-model="form.model" :placeholder="t('по умолчанию')" />
            </div>
          </div>

          <div class="flex flex-col gap-1.5">
            <Label class="flex items-center justify-between">
              <span>{{ t('Температура') }}</span>
              <span class="text-xs font-normal text-muted-foreground">{{ Number(form.temperature).toFixed(2) }}</span>
            </Label>
            <div class="flex items-center gap-3">
              <input
                type="range" min="0" max="1" step="0.05"
                v-model.number="form.temperature"
                class="h-2 flex-1 cursor-pointer accent-primary"
              />
              <Input
                type="number" min="0" max="1" step="0.05"
                v-model.number="form.temperature"
                class="h-9 w-20"
              />
            </div>
          </div>

          <!-- Инструменты: действия над данными (поиск/создание записей, статусы, комментарии) -->
          <label class="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-muted/30 p-3">
            <input type="checkbox" v-model="form.toolsEnabled" class="mt-0.5 size-4 accent-primary" />
            <span class="flex flex-col gap-0.5">
              <span class="flex items-center gap-1.5 text-sm font-medium text-foreground">
                <Wrench class="size-4 text-primary" /> {{ t('Инструменты (действия на данных)') }} </span>
              <span class="text-xs text-muted-foreground"> {{ t('Разрешить агенту искать, читать, создавать записи, менять статусы и оставлять комментарии — строго в пределах прав текущего пользователя. Работает только с боевым провайдером.') }} </span>
            </span>
          </label>

          <p class="rounded-md border border-dashed border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground"> {{ t('API-ключи задаются на сервере через переменные окружения (AI_API_KEY). В интерфейсе ключи не хранятся.') }} </p>

          <div class="flex justify-end border-t pt-3">
            <Button :disabled="saving || !form.name.trim()" @click="saveSettings">
              {{ saving ? t('Сохранение…') : t('Сохранить') }}
            </Button>
          </div>
        </CardContent>
      </Card>

      <!-- Card: База знаний (RAG) -->
      <Card>
        <CardHeader class="flex flex-row items-center justify-between gap-2 space-y-0">
          <CardTitle class="flex items-center gap-2 text-base">
            <BookOpen class="size-4 text-primary" /> {{ t('База знаний') }} <span class="text-sm font-normal text-muted-foreground">(RAG)</span>
          </CardTitle>
          <Badge variant="secondary">{{ detail.sources.length }}</Badge>
        </CardHeader>
        <CardContent class="flex flex-col gap-4">
          <ul class="flex flex-col divide-y">
            <li v-for="s in detail.sources" :key="s.id" class="flex items-start gap-3 py-3">
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm font-medium text-foreground">{{ s.title }}</p>
                <p class="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{{ excerpt(s.content) }}</p>
              </div>
              <Button
                variant="ghost" size="sm"
                class="shrink-0 text-muted-foreground hover:text-destructive"
                :aria-label="t('Удалить источник')"
                @click="removeSource(s.id)"
              >
                <Trash2 class="size-4" />
              </Button>
            </li>
            <li v-if="!detail.sources.length" class="py-8 text-center text-sm text-muted-foreground"> {{ t('База знаний пуста. Добавьте первый источник ниже.') }} </li>
          </ul>

          <div class="flex flex-col gap-2 rounded-lg bg-surface-subtle p-3">
            <div class="flex flex-col gap-1.5">
              <Label>{{ t('Заголовок источника') }}</Label>
              <Input v-model="newSource.title" :placeholder="t('Например, Регламент возвратов')" />
            </div>
            <div class="flex flex-col gap-1.5">
              <Label>{{ t('Содержимое') }}</Label>
              <Textarea
                v-model="newSource.content"
                rows="4"
                :placeholder="t('Текст, на который агент будет опираться при ответах')"
              />
            </div>
            <div class="flex justify-end">
              <Button
                size="sm"
                :disabled="addingSource || !newSource.title.trim() || !newSource.content.trim()"
                @click="addSource"
              >
                <Plus class="size-4" /> {{ addingSource ? t('Добавление…') : t('Добавить') }}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <!-- Card: Тест-площадка -->
      <Card>
        <CardHeader class="flex flex-row items-center gap-2 space-y-0">
          <CardTitle class="flex items-center gap-2 text-base">
            <Sparkles class="size-4 text-primary" /> {{ t('Тест-площадка') }} </CardTitle>
        </CardHeader>
        <CardContent class="flex flex-col gap-3">
          <div class="flex flex-col gap-1.5">
            <Label>{{ t('Запрос к агенту') }}</Label>
            <Textarea
              v-model="testPrompt"
              rows="3"
              :placeholder="t('Задайте вопрос — агент ответит с учётом промпта и базы знаний')"
              @keydown.ctrl.enter="runAgent"
              @keydown.meta.enter="runAgent"
            />
          </div>
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs text-muted-foreground">{{ t('Ctrl/⌘ + Enter — запустить') }}</span>
            <Button :disabled="running || !testPrompt.trim()" @click="runAgent">
              <Loader2 v-if="running" class="size-4 animate-spin" />
              <Send v-else class="size-4" />
              {{ running ? t('Выполняется…') : t('Запустить') }}
            </Button>
          </div>

          <div v-if="running" class="flex items-center gap-2 rounded-lg bg-surface-subtle px-4 py-6 text-sm text-muted-foreground">
            <Loader2 class="size-4 animate-spin" /> {{ t('Агент думает…') }}
          </div>

          <div v-else-if="runResult" class="flex flex-col gap-3 rounded-lg bg-surface-subtle p-4">
            <div class="flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <Bot class="size-4 text-primary" /> {{ t('Ответ агента') }} </div>
            <p class="whitespace-pre-wrap text-sm leading-relaxed text-foreground">{{ runResult.text }}</p>

            <div v-if="runResult.usedSources.length" class="flex flex-col gap-1.5 border-t pt-3">
              <span class="text-xs font-medium text-muted-foreground">
                {{ runResult.sourcesKind === 'matched'
                  ? t('Использованные источники')
                  : t('Ни один источник не подошёл к вопросу — переданы как общий контекст') }}
              </span>
              <div class="flex flex-wrap gap-1.5">
                <Badge v-for="u in runResult.usedSources" :key="u.id" variant="secondary" class="font-normal">
                  <BookOpen class="size-3" /> {{ u.title }}
                </Badge>
              </div>
            </div>
            <p v-else class="border-t pt-3 text-xs text-muted-foreground"> {{ t('Источники базы знаний не использовались.') }} </p>
          </div>
        </CardContent>
      </Card>
    </div>

    <!-- ничего не выбрано -->
    <Card v-else>
      <CardContent class="py-16 text-center text-sm text-muted-foreground"> {{ t('Выберите агента слева или создайте нового') }} </CardContent>
    </Card>
  </div>
</template>
