<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { req } from '../http';
import { confirmAction } from '@/lib/action-help';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { toast } from '@/components/ui/sonner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatKeyDate } from './key-expiry';
import { defaultKeyTools, sameKeyTools, toggleKeyTools, type KeyTool } from './key-tools';
import KeyToolPicker from './KeyToolPicker.vue';
import McpAccessConstructor from './McpAccessConstructor.vue';
import McpActionHistory from './McpActionHistory.vue';
import McpAdminPanelChoices from './McpAdminPanelChoices.vue';

interface Policy {
  version: number;
  mode: 'all' | 'selected' | 'off';
  userIds: number[];
  teamIds: number[];
  deniedUserIds: number[];
  allowedTools: string[];
  blockedCategories: string[];
}
interface ManagedKey {
  id: number;
  userId: number;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  roleLimit: string | null;
  allowedTools: string[] | null;
  canRevoke: boolean;
}
interface AdminData {
  policy: Policy;
  tools: (KeyTool & { categories: string[] })[];
  users: { id: number; name: string; role: string; isStaff: boolean; active: boolean }[];
  teams: { id: number; name: string }[];
  keys: ManagedKey[];
}

const modes = [
  { value: 'off', label: 'Запретить' },
  { value: 'selected', label: 'Выбрать сотрудников и отделы' },
  { value: 'all', label: 'Все сотрудники' },
] as const;
const categories = [
  ['mail', 'Почтовые ящики и письма'],
  ['records', 'Все карточки и задачи'],
  ['commercial', 'Сделки, договоры и финансовые записи'],
  ['wiki', 'База знаний'],
  ['activity', 'Журналы действий и активности'],
  ['attachments', 'Вложения'],
  ['development', 'Разработка'],
] as const;
const endpoint = '/api/mcp/admin';
const data = ref<AdminData>();
const draft = ref<Policy>();
const tab = ref<string | number>('policy');
const loading = ref(false);
const saving = ref(false);
const revoking = ref<number>();
const loadError = ref('');
const saveError = ref('');
const conflict = ref(false);
const historyKey = ref<ManagedKey>();
const keySearch = ref('');
const employees = computed(() => data.value?.users.filter(user =>
  user.role === 'member' && user.isStaff && user.active) ?? []);
const userNames = computed(() => new Map(data.value?.users.map(user => [user.id, user.name])));
const owner = (key: ManagedKey) => userNames.value.get(key.userId) ?? 'Пользователь №' + key.userId;
const visibleKeys = computed(() => {
  const query = keySearch.value.toLowerCase().trim();
  return data.value?.keys.filter(key => (owner(key) + ' ' + key.name).toLowerCase().includes(query)) ?? [];
});
const editableTools = computed(() => {
  const blocked = new Set(draft.value?.blockedCategories);
  return data.value?.tools.filter(tool => !tool.categories.some(key => blocked.has(key))) ?? [];
});
const effectiveTools = computed(() => editableTools.value.filter(tool => draft.value?.allowedTools.includes(tool.name)));
const effectiveCount = computed(() => effectiveTools.value.length);
const mailAllowed = computed(() => effectiveTools.value.some(tool => tool.name.startsWith('mail_')));
const changesAllowed = computed(() => effectiveTools.value.some(tool => !tool.readOnly));
const dirty = computed(() => {
  const before = data.value?.policy;
  const after = draft.value;
  if (!before || !after) return false;
  return before.mode !== after.mode || !sameKeyTools(before.allowedTools, after.allowedTools)
    || !sameKeyTools(before.blockedCategories, after.blockedCategories)
    || (['userIds', 'teamIds', 'deniedUserIds'] as const).some(field =>
      before[field].length !== after[field].length || after[field].some(id => !before[field].includes(id)));
});
const disabled = computed(() => saving.value || conflict.value || loading.value);
function selectPeople(field: 'userIds' | 'deniedUserIds', ids: number[]) {
  const policy = draft.value;
  if (!policy) return;
  const opposite = field === 'userIds' ? 'deniedUserIds' : 'userIds';
  policy[field] = ids;
  policy[opposite] = policy[opposite].filter(id => !ids.includes(id));
}
function reset() {
  const policy = data.value?.policy;
  if (!policy) return;
  draft.value = {
    ...policy, userIds: [...policy.userIds], teamIds: [...policy.teamIds], deniedUserIds: [...policy.deniedUserIds],
    allowedTools: [...policy.allowedTools], blockedCategories: [...policy.blockedCategories],
  };
  saveError.value = '';
  conflict.value = false;
}
function message(error: unknown) {
  return error instanceof Error ? error.message : 'Не удалось выполнить запрос. Повторите попытку.';
}
async function load() {
  if (loading.value || saving.value || revoking.value !== undefined) return;
  loading.value = true;
  loadError.value = '';
  try {
    data.value = await req<AdminData>(endpoint);
    reset();
  } catch (error) {
    loadError.value = message(error);
  } finally {
    loading.value = false;
  }
}
async function save() {
  if (!draft.value || !data.value || disabled.value || !dirty.value) return;
  saving.value = true;
  saveError.value = '';
  try {
    if (!effectiveCount.value && !(await confirmAction('Отключить все инструменты MCP?', {
      effect: 'Ни один ключ не сможет вызвать инструменты.',
      scope: 'Все ключи организации, включая ключи администраторов и владельца.',
      undo: 'Разрешите нужные источники и инструменты, затем сохраните доступ.',
    }, { confirmLabel: 'Отключить все', destructive: true }))) return;
    data.value.policy = await req<Policy>(endpoint + '/policy', { method: 'PUT', body: JSON.stringify(draft.value) });
    reset();
    toast.success('Настройки доступа к MCP сохранены');
  } catch (error) {
    if (error && typeof error === 'object' && 'status' in error && error.status === 409) conflict.value = true;
    else saveError.value = message(error);
  } finally {
    saving.value = false;
  }
}
async function revoke(key: ManagedKey) {
  if (!key.canRevoke || !data.value || loading.value || revoking.value !== undefined) return;
  revoking.value = key.id;
  try {
    if (!(await confirmAction('Отозвать ключ «' + key.name + '»?', {
      effect: 'Клиенты с этим ключом потеряют доступ.',
      scope: 'Владелец ключа — ' + owner(key) + '. Остальные ключи продолжат работать.',
      undo: 'Отзыв необратим. Если доступ разрешён, пользователь может создать новый ключ.',
    }, { confirmLabel: 'Отозвать', destructive: true }))) return;
    await req(endpoint + '/keys/' + key.id, { method: 'DELETE' });
    data.value.keys = data.value.keys.filter(item => item.id !== key.id);
    if (historyKey.value?.id === key.id) historyKey.value = undefined;
    toast.success('Ключ отозван');
  } catch (error) {
    toast.error(message(error));
  } finally {
    revoking.value = undefined;
  }
}
function showHistory(key: ManagedKey) {
  historyKey.value = key;
  tab.value = 'history';
}
onMounted(load);
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span class="text-muted-foreground">Управление внешними ИИ-агентами организации</span>
      <a class="text-primary underline underline-offset-4" href="#view=settings&s=my-mcp">Мои ключи MCP</a>
    </div>
    <Banner v-if="loadError" tone="danger">
      {{ loadError }}
      <template #actions><Button size="sm" variant="outline" @click="load">Повторить</Button></template>
    </Banner>
    <p v-if="loading" role="status" class="text-sm text-muted-foreground">Загружаем настройки…</p>
    <Tabs v-if="data && draft" v-model="tab" class="min-w-0 space-y-3">
      <TabsList aria-label="Управление MCP" class="h-auto flex-wrap justify-start">
        <TabsTrigger value="policy">Доступ</TabsTrigger>
        <TabsTrigger value="keys">Ключи</TabsTrigger>
        <TabsTrigger value="history">Журнал</TabsTrigger>
        <TabsTrigger value="rules">Правила</TabsTrigger>
      </TabsList>
      <TabsContent value="policy" class="space-y-4">
        <Card>
          <CardHeader><CardTitle class="text-base">Кто может подключать агентов</CardTitle></CardHeader>
          <CardContent class="space-y-3">
            <SegmentedControl v-model="draft.mode" :options="modes" aria-label="Доступ сотрудников к MCP" :disabled="disabled" />
            <p class="text-sm text-muted-foreground">
              Режим действует для участников и администраторов с дополнительной ограничивающей ролью.
              Внешним пользователям доступ закрыт. Владелец и администраторы без ограничений сохраняют доступ.
            </p>
            <p v-if="draft.mode !== 'selected' && (draft.teamIds.length || draft.userIds.length)" class="text-sm text-muted-foreground">
              Выбранные ранее сотрудники и отделы сохранятся. Их список снова будет действовать в режиме выбора.
            </p>
            <Banner v-if="draft.mode !== 'off' && (mailAllowed || changesAllowed)" tone="warning" title="Проверьте права перед подключением сотрудников">
              <p v-if="mailAllowed">Участники смогут разрешить внешнему агенту доступ к своей почте.</p>
              <p v-if="changesAllowed">Участники смогут выбрать инструменты, которые изменяют данные в пределах их прав.</p>
              <p>Для первого подключения выберите «Только чтение» ниже. Это отключит изменение данных, почту и просмотр журнала посещений для всех ключей.</p>
            </Banner>
            <template v-if="draft.mode !== 'off'">
              <p class="text-sm">
                <template v-if="draft.mode === 'selected'">Доступ получат выбранные сотрудники и участники выбранных отделов. </template>
                Исключения имеют приоритет, даже если доступ открыт всему отделу.
              </p>
              <div class="grid gap-4 md:grid-cols-3">
                <template v-if="draft.mode === 'selected'">
                  <McpAdminPanelChoices v-model="draft.teamIds" label="Отделы" :options="data.teams" :disabled="disabled" />
                  <McpAdminPanelChoices label="Сотрудники" :model-value="draft.userIds" :options="employees" :disabled="disabled"
                    @update:model-value="selectPeople('userIds', $event)" />
                </template>
                <McpAdminPanelChoices label="Исключения" :model-value="draft.deniedUserIds" :options="employees" :disabled="disabled"
                  @update:model-value="selectPeople('deniedUserIds', $event)" />
              </div>
              <Banner v-if="draft.mode === 'selected' && !draft.teamIds.length && !draft.userIds.length" tone="warning">
                Никто не выбран. После сохранения доступ сотрудников будет закрыт.
              </Banner>
            </template>
            <Banner v-else tone="warning">После сохранения сотрудники не смогут использовать свои ключи или создавать новые.</Banner>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle class="text-base">Какие источники запретить</CardTitle></CardHeader>
          <CardContent class="space-y-3">
            <p class="text-sm">Запреты действуют на все ключи организации, включая ключи владельца и администраторов.</p>
            <div class="grid gap-x-4 gap-y-1 md:grid-cols-2">
              <label v-for="[id, label] in categories" :key="id" class="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox :aria-label="label" :model-value="draft.blockedCategories.includes(id)" :disabled="disabled"
                  @update:model-value="draft.blockedCategories = toggleKeyTools(draft.blockedCategories, [id], $event === true)" />
                <span>{{ label }}</span>
              </label>
            </div>
            <p class="text-sm text-muted-foreground">
              Блокируются и общие инструменты, через которые можно получить данные запрещённой категории.
              Содержимое свободного текста в других источниках автоматически не распознаётся.
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle class="text-base">Разрешённые инструменты организации</CardTitle>
            <p aria-live="polite" class="text-sm">Доступно {{ effectiveCount }} из {{ data.tools.length }}. Права самого пользователя и ключа продолжают действовать.</p>
            <p v-if="draft.mode === 'off' && mailAllowed" class="text-sm text-muted-foreground">
              Владелец и администраторы по-прежнему могут разрешить доступ к своей почте.
            </p>
          </CardHeader>
          <CardContent class="space-y-3">
            <p v-if="editableTools.length !== data.tools.length" class="text-sm text-muted-foreground">
              Скрыто из-за запретов по источникам — {{ data.tools.length - editableTools.length }}.
              После снятия запрета прежний выбор вернётся, если вы не заменили его быстрым выбором.
            </p>
            <ButtonGroup :attached="false" aria-label="Быстрый выбор инструментов организации" class="flex-wrap">
              <Button size="sm" variant="outline" :disabled="disabled" @click="draft.allowedTools = defaultKeyTools(editableTools)">Только чтение</Button>
              <Button size="sm" variant="outline" :disabled="disabled" @click="draft.allowedTools = editableTools.map(tool => tool.name)">Все доступные</Button>
              <Button size="sm" variant="ghost" :disabled="disabled" @click="draft.allowedTools = []">Снять все</Button>
            </ButtonGroup>
            <KeyToolPicker v-if="editableTools.length" v-model="draft.allowedTools" :tools="editableTools" :disabled="disabled" />
            <Banner v-if="!effectiveCount" tone="warning">Все инструменты для всех ключей будут заблокированы.</Banner>
          </CardContent>
        </Card>
        <Banner v-if="conflict" tone="warning">
          Другой администратор изменил доступ. Загрузите его версию и повторите свои изменения. Черновик будет заменён.
          <template #actions>
            <Button size="sm" variant="outline" :disabled="loading" @click="load">Загрузить актуальные настройки</Button>
          </template>
        </Banner>
        <Banner v-else-if="saveError" tone="danger">{{ saveError }}</Banner>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <p class="text-sm text-muted-foreground">Изменения применятся при следующем запросе агента, в том числе к ранее выданным ключам.</p>
          <ButtonGroup :attached="false" aria-label="Изменения доступа">
            <Button variant="outline" :disabled="disabled || !dirty" @click="reset">Отменить</Button>
            <Button :disabled="disabled || !dirty" @click="save">{{ saving ? 'Сохраняем…' : 'Сохранить доступ' }}</Button>
          </ButtonGroup>
        </div>
      </TabsContent>
      <TabsContent value="keys">
        <Card>
          <CardHeader><CardTitle class="text-base">Ключи организации · {{ data.keys.length }}</CardTitle></CardHeader>
          <CardContent class="space-y-3">
            <div class="flex flex-wrap items-center gap-2">
              <Input v-model="keySearch" aria-label="Поиск ключа или владельца" type="search" placeholder="Ключ или владелец" class="max-w-sm" />
              <Button variant="outline" :disabled="loading || dirty || revoking !== undefined" @click="load">Обновить</Button>
            </div>
            <p v-if="dirty" class="text-sm text-muted-foreground">Для обновления списка сохраните или отмените изменения доступа.</p>
            <Table v-if="visibleKeys.length">
              <TableHeader>
                <TableRow>
                  <TableHead>Владелец и ключ</TableHead><TableHead>Выданные права</TableHead>
                  <TableHead>Срок</TableHead><TableHead>Использован</TableHead><TableHead>Действия</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableRow v-for="key in visibleKeys" :key="key.id">
                  <TableCell>
                    <p class="font-medium">{{ owner(key) }}</p>
                    <p class="max-w-64 break-words">{{ key.name }} · №{{ key.id }}</p>
                  </TableCell>
                  <TableCell>
                    {{ key.roleLimit === 'member' ? 'Участник' : key.roleLimit === 'admin' ? 'Администратор' : 'По роли владельца' }}
                    <details v-if="key.allowedTools" class="mt-1 text-xs">
                      <summary class="cursor-pointer">Инструментов — {{ key.allowedTools.length }}</summary>
                      <p class="max-w-56 break-words">{{ key.allowedTools.join(', ') }}</p>
                    </details>
                    <p v-else class="text-xs text-muted-foreground">Старый ключ без списка</p>
                  </TableCell>
                  <TableCell>
                    <p class="text-xs text-muted-foreground">Создан {{ formatKeyDate(key.createdAt) }}</p>
                    <span v-if="Date.parse(key.expiresAt) <= Date.now()" class="text-destructive">Истёк {{ formatKeyDate(key.expiresAt) }}</span>
                    <span v-else>До {{ formatKeyDate(key.expiresAt) }}</span>
                  </TableCell>
                  <TableCell>{{ key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleString('ru-RU') : 'Ни разу' }}</TableCell>
                  <TableCell>
                    <ButtonGroup :attached="false" class="flex-wrap" :aria-label="'Ключ ' + key.name">
                      <Button variant="outline" size="sm" :aria-label="'История ключа ' + key.name" @click="showHistory(key)">История</Button>
                      <Button v-if="key.canRevoke" variant="destructive-soft" size="sm"
                        :disabled="revoking !== undefined || loading" @click="revoke(key)">Отозвать</Button>
                    </ButtonGroup>
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
            <p v-else class="text-sm text-muted-foreground">{{ keySearch ? 'Совпадений нет' : 'Ключей пока нет' }}</p>
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="history" class="space-y-3">
        <Banner v-if="historyKey" tone="info">
          {{ owner(historyKey) }} · {{ historyKey.name }} · №{{ historyKey.id }}
          <template #actions><Button size="sm" variant="outline" @click="historyKey = undefined">Все действия</Button></template>
        </Banner>
        <McpActionHistory admin :api-key-id="historyKey?.id" />
      </TabsContent>
      <TabsContent value="rules"><McpAccessConstructor rules-only /></TabsContent>
    </Tabs>
  </div>
</template>
