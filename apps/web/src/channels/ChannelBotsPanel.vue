<script setup lang="ts">
/**
 * Боты мессенджеров для обращений — как «Собственный бот» в Планфиксе.
 *
 * Клиент пишет боту — сообщение становится обращением; ответ из карточки
 * обращения уходит через того же бота. У каждого бота своя команда для новых
 * обращений и своё приветствие на /start. Видят и меняют владелец и администратор.
 */
import { computed, onMounted, ref } from 'vue';
import { api, type TeamRow } from '../api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import type { Person } from '@/lib/people';
import BotRoutingFields from './BotRoutingFields.vue';
import { BOT_CHANNELS, botState, channelBotsApi, type BotChannel, type BotRouting, type ChannelBot } from './channel-bots';
import { intlLocale, t as tr } from '@/i18n';

const bots = ref<ChannelBot[]>([]);
const teams = ref<TeamRow[]>([]);
const projects = ref<Array<{ id: number; title: string }>>([]);
const people = ref<Person[]>([]);
const loading = ref(false);
const busyId = ref<number | null>(null);
const adding = ref(false);
const NO_ROUTING: BotRouting = { teamId: null, projectId: null, assigneeIds: [] };
const form = ref<{ channel: BotChannel; token: string; greeting: string }>({ channel: 'telegram', token: '', greeting: '' });
const formRouting = ref<BotRouting>({ ...NO_ROUTING });
const editingId = ref<number | null>(null);
const edit = ref<{ greeting: string; token: string }>({ greeting: '', token: '' });
const editRouting = ref<BotRouting>({ ...NO_ROUTING });

const channelMeta = (key: BotChannel) => BOT_CHANNELS.find((c) => c.key === key)!;
const teamName = (id: number | null) => (id == null ? tr('команда по умолчанию') : teams.value.find((t) => t.id === id)?.name ?? tr('команда #{v0}', { v0: id }));
/** Куда попадают обращения бота — одной строкой под его именем. */
function routingText(bot: ChannelBot): string {
  const project = bot.projectId == null ? '' : tr('проект «{v0}»', { v0: projects.value.find((p) => p.id === bot.projectId)?.title ?? `#${bot.projectId}` });
  const who = bot.assigneeIds.map((id) => people.value.find((p) => p.id === id)?.name ?? `#${id}`).join(', ');
  return [teamName(bot.teamId), project, who ? tr('операторы: {v0}', { v0: who }) : tr('операторы — вся команда')].filter(Boolean).join(' · ');
}
const tokenHint = computed(() => tr(channelMeta(form.value.channel).tokenHint));
const tokenLabel = computed(() => tr(channelMeta(form.value.channel).tokenLabel));
const message = (e: unknown) => (e instanceof Error ? e.message : tr('Непредвиденная ошибка'));
const replace = (bot: ChannelBot) => { bots.value = bots.value.map((b) => (b.id === bot.id ? bot : b)); };

async function load(): Promise<void> {
  loading.value = true;
  try {
    const [list, teamRows, projectRows, users] = await Promise.all([
      channelBotsApi.list(), api.teams(), api.recordsLookup('project'), api.users(),
    ]);
    bots.value = list;
    teams.value = teamRows;
    projects.value = projectRows.map((r) => ({ id: r.id, title: r.title || `#${r.id}` })).sort((a, b) => a.title.localeCompare(b.title, intlLocale()));
    // Исполнителем бывает сотрудник или отдел, но не ИИ-агент и не клиент.
    people.value = users.filter((u) => u.status === 'active' && u.kind !== 'agent' && u.kind !== 'client');
  } catch (e) {
    toast.error(message(e));
  } finally {
    loading.value = false;
  }
}
onMounted(load);

async function add(): Promise<void> {
  if (!form.value.token.trim()) { toast.error(tr('Вставьте токен бота')); return; }
  adding.value = true;
  try {
    const bot = await channelBotsApi.add({ ...form.value, ...formRouting.value, token: form.value.token.trim() });
    bots.value = [...bots.value, bot];
    form.value = { ...form.value, token: '', greeting: '' };
    formRouting.value = { ...NO_ROUTING };
    toast.success(tr('Бот «{v0}» добавлен. Нажмите «Подключить», чтобы он начал принимать сообщения.', { v0: bot.title }));
  } catch (e) {
    toast.error(message(e));
  } finally {
    adding.value = false;
  }
}

/**
 * Выполнить действие над ботом. true — действие выполнено; false — ошибка
 * (показана); undefined — человек отказался в подтверждении. Успех объявляем
 * только при true: иначе «бот принимает сообщения» после отмены — неправда.
 */
async function run(bot: ChannelBot, action: () => Promise<ChannelBot | undefined>, done?: string): Promise<boolean | undefined> {
  busyId.value = bot.id;
  try {
    const updated = await action();
    if (!updated) return undefined;
    replace(updated);
    if (done) toast.success(done);
    return true;
  } catch (e) {
    toast.error(message(e));
    await load(); // ошибка подключения записана у бота — покажем её в строке
    return false;
  } finally {
    busyId.value = null;
  }
}

async function connect(bot: ChannelBot): Promise<void> {
  await run(bot, async () => {
    try {
      return await channelBotsApi.connect(bot.id);
    } catch (e) {
      if ((e as { status?: number }).status !== 409) throw e;
      // Бот занят другой системой (например, Планфиксом): только с явным согласием.
      const ok = await confirmAction(tr('Подключить бота «{v0}» всё равно?\n\n{v1}', { v0: bot.title, v1: message(e) }), {
        effect: tr('Сообщения этому боту начнут приходить сюда, а прежняя система перестанет их получать.'),
        scope: tr('Только этот бот. Его старая переписка в прежней системе остаётся там.'),
        undo: tr('Отключите бота здесь и заново подключите его в прежней системе.'),
      });
      if (!ok) return undefined;
      return channelBotsApi.connect(bot.id, true);
    }
  }, tr('Бот «{v0}» принимает сообщения', { v0: bot.title }));
}

async function disconnect(bot: ChannelBot): Promise<void> {
  if (!(await confirmAction(tr('Отключить приём у бота «{v0}»?', { v0: bot.title }), {
    effect: tr('Новые сообщения боту перестанут приходить в Team ERP; бот у клиентов останется.'),
    scope: tr('Только этот бот. Заведённые обращения и переписка сохраняются.'),
    undo: tr('Нажмите «Подключить» снова.'),
  }))) return;
  await run(bot, () => channelBotsApi.disconnect(bot.id), tr('Приём у бота «{v0}» отключён', { v0: bot.title }));
}

/**
 * Выключение — без подтверждения оно молча теряло сообщения клиентов: бот
 * продолжает принимать доставку, но обращений не заводит (аудит 12.10.2026).
 */
async function toggle(bot: ChannelBot): Promise<void> {
  if (bot.isActive && !(await confirmAction(tr('Выключить бота «{v0}»?', { v0: bot.title }), {
    effect: tr('Сообщения клиентов этому боту перестанут становиться обращениями и НЕ сохранятся — клиент не узнает, что его не прочитали.'),
    scope: tr('Только этот бот. Заведённые обращения и переписка сохраняются.'),
    undo: tr('Нажмите «Включить». Сообщения, пришедшие пока бот выключен, не восстановятся.'),
  }))) return;
  await run(bot, () => channelBotsApi.update(bot.id, { isActive: !bot.isActive }));
}

function startEdit(bot: ChannelBot): void {
  editingId.value = bot.id;
  edit.value = { greeting: bot.greeting, token: '' };
  editRouting.value = { teamId: bot.teamId, projectId: bot.projectId, assigneeIds: [...bot.assigneeIds] };
}

async function saveEdit(bot: ChannelBot): Promise<void> {
  const token = edit.value.token.trim();
  const ok = await run(bot, () => channelBotsApi.update(bot.id, {
    greeting: edit.value.greeting, ...editRouting.value, ...(token ? { token } : {}),
  }), token ? tr('Токен заменён, настройки сохранены') : tr('Настройки бота сохранены'));
  // Ошибка — форма остаётся открытой: введённое приветствие и токен не теряются.
  if (ok) editingId.value = null;
}

async function remove(bot: ChannelBot): Promise<void> {
  if (!(await confirmAction(tr('Удалить бота «{v0}»?', { v0: bot.title }), {
    effect: tr('Бот перестанет принимать сообщения, его токен будет стёрт.'),
    scope: tr('Обращения и переписка бота остаются, но ответить в них через этого бота будет нельзя.'),
    undo: tr('Не отменяется: добавленный заново бот — новая запись, старые обращения к нему не привяжутся. Если отозвали токен — замените его в «Настроить», удалять бота не нужно.'),
  }))) return;
  busyId.value = bot.id;
  try {
    await channelBotsApi.remove(bot.id);
    bots.value = bots.value.filter((b) => b.id !== bot.id);
    toast.success(tr('Бот «{v0}» удалён', { v0: bot.title }));
  } catch (e) {
    toast.error(message(e));
  } finally {
    busyId.value = null;
  }
}
</script>

<template>
  <section class="mb-6 rounded-card border bg-card p-4 shadow-card">
    <div class="mb-1 flex items-center gap-2">
      <h2 class="text-base font-semibold">{{ tr('Боты для обращений') }}</h2>
      <Badge variant="secondary">{{ bots.length }}</Badge>
    </div>
    <p class="mb-4 text-sm text-muted-foreground"> {{ tr('Клиент пишет боту — сообщение становится обращением. Ответ из карточки обращения уходит через того же бота.') }} </p>

    <ul v-if="bots.length" class="mb-4 divide-y rounded-lg border">
      <li v-for="bot in bots" :key="bot.id" class="flex flex-col gap-2 p-3">
        <div class="flex flex-wrap items-center gap-2">
          <Badge class="border-transparent text-white" :style="{ background: channelMeta(bot.channel).color }">{{ channelMeta(bot.channel).label }}</Badge>
          <span class="font-medium">{{ bot.title }}</span>
          <!-- У WhatsApp вместо ника — номера, и они уже в названии. -->
          <span v-if="bot.username && bot.channel !== 'whatsapp'" class="text-sm text-muted-foreground">@{{ bot.username }}</span>
          <span class="flex-1"></span>
          <span
            class="text-xs"
            :class="{ 'text-[var(--success)]': botState(bot).tone === 'ok', 'text-muted-foreground': botState(bot).tone === 'off', 'text-warning-foreground': botState(bot).tone === 'warn' }"
          >{{ botState(bot).text }}</span>
        </div>
        <p class="text-xs text-muted-foreground">{{ routingText(bot) }}</p>
        <p v-if="bot.lastError" class="text-xs text-destructive">{{ tr('Последняя ошибка:') }} {{ bot.lastError }}</p>
        <div v-if="editingId === bot.id" class="grid gap-2">
          <BotRoutingFields v-model="editRouting" :teams="teams" :projects="projects" :people="people" />
          <Textarea v-model="edit.greeting" rows="2" :placeholder="tr('Приветствие на /start (необязательно)')" :aria-label="tr('Приветствие')" />
          <Input v-model="edit.token" type="password" autocomplete="new-password" :placeholder="tr('Новый токен — только если старый отозвали')" :aria-label="tr('Новый токен бота')" />
          <div class="flex gap-2">
            <Button size="sm" :disabled="busyId === bot.id" @click="saveEdit(bot)">{{ tr('Сохранить') }}</Button>
            <Button size="sm" variant="ghost" @click="editingId = null">{{ tr('Отмена') }}</Button>
          </div>
        </div>
        <div v-else class="flex flex-wrap gap-2">
          <Button v-if="!bot.connected" size="sm" :disabled="busyId === bot.id" @click="connect(bot)">{{ tr('Подключить') }}</Button>
          <Button v-else size="sm" variant="outline" :disabled="busyId === bot.id" @click="disconnect(bot)">{{ tr('Отключить приём') }}</Button>
          <Button size="sm" variant="outline" :disabled="busyId === bot.id" @click="toggle(bot)">{{ bot.isActive ? tr('Выключить') : tr('Включить') }}</Button>
          <Button size="sm" variant="outline" :disabled="busyId === bot.id" @click="startEdit(bot)">{{ tr('Настроить') }}</Button>
          <Button size="sm" variant="ghost" class="text-destructive" :disabled="busyId === bot.id" @click="remove(bot)">{{ tr('Удалить') }}</Button>
        </div>
      </li>
    </ul>
    <p v-else-if="!loading" class="mb-4 text-sm text-muted-foreground">{{ tr('Ботов пока нет.') }}</p>

    <form class="grid gap-2 sm:grid-cols-[152px_1fr]" autocomplete="off" @submit.prevent="add">
      <Select :model-value="form.channel" @update:model-value="form.channel = $event as BotChannel">
        <SelectTrigger class="h-9 w-full" :aria-label="tr('Мессенджер')">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem v-for="c in BOT_CHANNELS" :key="c.key" :value="c.key">{{ c.label }}</SelectItem>
        </SelectContent>
      </Select>
      <!-- new-password: на «off» Chrome всё равно предлагает сохранить поле в менеджер паролей. -->
      <Input v-model="form.token" type="password" :placeholder="tokenLabel" :aria-label="tokenLabel" autocomplete="new-password" />
      <BotRoutingFields v-model="formRouting" class="sm:col-span-2" :teams="teams" :projects="projects" :people="people" />
      <Textarea v-model="form.greeting" rows="2" class="sm:col-span-2" :placeholder="tr('Приветствие на /start (необязательно)')" :aria-label="tr('Приветствие')" />
      <p class="text-xs text-muted-foreground sm:col-span-2">{{ tokenHint }} {{ tr('Токен хранится зашифрованным и больше не показывается.') }}</p>
      <div class="sm:col-span-2"><Button type="submit" :disabled="adding">{{ adding ? tr('Проверяем токен…') : tr('Добавить бота') }}</Button></div>
    </form>
  </section>
</template>
