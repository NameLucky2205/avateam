<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
// Email-привязки: произвольный входящий адрес → запись.
//
// Раньше привязки настраивались только через API: поля были, экрана не было.
// Тут всё, что умеет приём: куда попадёт письмо, от кого его принимать, класть
// ли тело комментарием и отвечать ли отправителю.
import { computed, onMounted, reactive, ref } from 'vue';
import { currentUser } from '@/auth';
import { req } from '../../http';
import { api, type SearchHit } from '../../api';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui/sonner';
import {
  AtSign, Plus, Pencil, Trash2, Loader2, Power, Search, X, Reply,
  ShieldCheck, MessageSquare,
} from '@/components/icons';
import { t } from '@/i18n';

interface AutoReply { subject?: string; text: string }
interface BindingConfig {
  createCommentsFromBody?: boolean;
  allowedSenders?: string[];
  autoReply?: AutoReply;
}
interface EmailBinding {
  id: number;
  targetType: string;
  targetId: number;
  targetTitle: string | null;
  address: string;
  config: BindingConfig;
  isActive: boolean;
}

const bindings = ref<EmailBinding[]>([]);
const loading = ref(false);
const error = ref('');
const pendingId = ref<number | null>(null);

/** Управлять привязками могут только owner/admin без дополнительной роли (как onlyAdmins в API). */
const canManage = computed<boolean>(() => {
  const user = currentUser.value;
  if (!user) return false;
  return user.role === 'owner' || (user.role === 'admin' && user.permissionRoleId == null);
});

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    bindings.value = await req<EmailBinding[]>('/api/email-bindings');
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить привязки');
  } finally {
    loading.value = false;
  }
}

onMounted(load);

// ── форма (создание и правка одним диалогом) ──
interface FormState {
  id: number | null;
  address: string;
  targetId: number | null;
  targetTitle: string;
  senders: string;
  asComment: boolean;
  autoReplyOn: boolean;
  autoReplySubject: string;
  autoReplyText: string;
}

function emptyForm(): FormState {
  return {
    id: null, address: '', targetId: null, targetTitle: '',
    senders: '', asComment: false,
    autoReplyOn: false, autoReplySubject: '', autoReplyText: '',
  };
}

const form = reactive<FormState>(emptyForm());
const dialogOpen = ref(false);
const saving = ref(false);
const isEdit = computed<boolean>(() => form.id != null);

function openCreate(): void {
  if (!canManage.value) return;
  Object.assign(form, emptyForm());
  hits.value = [];
  query.value = '';
  dialogOpen.value = true;
}

function openEdit(b: EmailBinding): void {
  if (!canManage.value) return;
  Object.assign(form, {
    id: b.id,
    address: b.address,
    targetId: b.targetId,
    targetTitle: b.targetTitle ?? t('запись №{v0}', { v0: b.targetId }),
    senders: (b.config.allowedSenders ?? []).join(', '),
    asComment: b.config.createCommentsFromBody === true,
    autoReplyOn: b.config.autoReply != null,
    autoReplySubject: b.config.autoReply?.subject ?? '',
    autoReplyText: b.config.autoReply?.text ?? '',
  });
  hits.value = [];
  query.value = '';
  dialogOpen.value = true;
}

// ── выбор целевой записи поиском ──
const query = ref('');
const hits = ref<SearchHit[]>([]);
const searching = ref(false);
let searchTimer: ReturnType<typeof setTimeout> | null = null;

function onQuery(value: string): void {
  query.value = value;
  if (searchTimer != null) clearTimeout(searchTimer);
  if (!value.trim()) { hits.value = []; return; }
  searchTimer = setTimeout(() => { void runSearch(); }, 300);
}

async function runSearch(): Promise<void> {
  searching.value = true;
  try {
    hits.value = (await api.search(query.value.trim())).slice(0, 8);
  } catch {
    hits.value = [];
  } finally {
    searching.value = false;
  }
}

function pickTarget(hit: SearchHit): void {
  form.targetId = hit.id;
  form.targetTitle = hit.title;
  hits.value = [];
  query.value = '';
}

/**
 * Список отправителей из строки. Пустой список означает «принимать от всех» —
 * поэтому пустое поле и отсутствие ключа в config это одно и то же.
 */
function parseSenders(raw: string): string[] {
  return raw
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
}

const canSave = computed<boolean>(() =>
  form.address.trim().length > 0
  && form.targetId != null
  && (!form.autoReplyOn || form.autoReplyText.trim().length > 0));

function buildConfig(): BindingConfig {
  const config: BindingConfig = {};
  const senders = parseSenders(form.senders);
  if (senders.length > 0) config.allowedSenders = senders;
  if (form.asComment) config.createCommentsFromBody = true;
  if (form.autoReplyOn && form.autoReplyText.trim()) {
    const subject = form.autoReplySubject.trim();
    config.autoReply = subject
      ? { subject, text: form.autoReplyText.trim() }
      : { text: form.autoReplyText.trim() };
  }
  return config;
}

async function save(): Promise<void> {
  if (!canSave.value) return;
  saving.value = true;
  try {
    const body = {
      targetType: 'record',
      targetId: form.targetId,
      address: form.address.trim(),
      config: buildConfig(),
    };
    if (isEdit.value) {
      await req<EmailBinding>(`/api/email-bindings/${form.id}`, {
        method: 'PATCH', body: JSON.stringify(body),
      });
      toast.success(t('Привязка обновлена'));
    } else {
      await req<EmailBinding>('/api/email-bindings', {
        method: 'POST', body: JSON.stringify(body),
      });
      toast.success(t('Привязка создана'));
    }
    dialogOpen.value = false;
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить'));
  } finally {
    saving.value = false;
  }
}

async function toggleActive(b: EmailBinding): Promise<void> {
  if (!canManage.value) return;
  pendingId.value = b.id;
  try {
    await req<EmailBinding>(`/api/email-bindings/${b.id}`, {
      method: 'PATCH', body: JSON.stringify({ isActive: !b.isActive }),
    });
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось изменить'));
  } finally {
    pendingId.value = null;
  }
}

async function remove(b: EmailBinding): Promise<void> {
  if (!canManage.value) return;
  if (!(await confirmAction(t('Удалить привязку «{v0}»? Письма на этот адрес перестанут попадать в запись.', { v0: b.address }), {'effect': t('Новые письма на этот адрес перестанут попадать в запись.'), 'scope': t('Выбранная привязка; ранее полученные письма останутся.'), 'undo': t('Привязку можно настроить заново.')}))) return;
  pendingId.value = b.id;
  try {
    await req<{ ok: true }>(`/api/email-bindings/${b.id}`, { method: 'DELETE' });
    await load();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить'));
  } finally {
    pendingId.value = null;
  }
}
</script>

<template>
  <div class="max-w-3xl space-y-4">
    <header class="flex items-center gap-2">
      <p class="min-w-0 flex-1 text-xs text-muted-foreground"> {{ t('Письмо на такой адрес попадает в ленту привязанной записи.') }} </p>
      <Button v-if="canManage" type="button" variant="default" size="default" @click="openCreate">
        <Plus class="size-4" /> {{ t('Привязать адрес') }} </Button>
    </header>

    <div v-if="loading" class="grid place-items-center py-10 text-muted-foreground">
      <Loader2 class="size-5 animate-spin" />
    </div>

    <Banner v-else-if="error" tone="danger">{{ error }}</Banner>

    <p
      v-else-if="bindings.length === 0"
      class="rounded-lg border border-dashed border-border px-3 py-8 text-center text-sm text-muted-foreground"
    > {{ t('Привязок пока нет. Привяжите адрес — и переписка по нему будет собираться в одной записи.') }} </p>

    <ul v-else class="space-y-1.5">
      <li
        v-for="b in bindings"
        :key="b.id"
        class="flex items-start gap-2.5 rounded-lg border border-border px-3 py-2.5"
        :class="b.isActive ? '' : 'opacity-60'"
      >
        <span class="mt-0.5 grid size-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <AtSign class="size-4" />
        </span>
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-medium text-foreground">{{ b.address }}</p>
          <p class="truncate text-xs text-muted-foreground">
            → {{ b.targetTitle ?? t('запись №{v0}', { v0: b.targetId }) }}
          </p>
          <!-- Что именно настроено, видно списком: иначе о поведении приёма
               приходится догадываться по самому факту существования привязки. -->
          <div class="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span v-if="b.config.allowedSenders?.length" class="inline-flex items-center gap-1">
              <ShieldCheck class="size-3" /> {{ t('только от:') }} {{ b.config.allowedSenders.join(', ') }}
            </span>
            <span v-if="b.config.createCommentsFromBody" class="inline-flex items-center gap-1">
              <MessageSquare class="size-3" /> {{ t('комментарием') }} </span>
            <span v-if="b.config.autoReply" class="inline-flex items-center gap-1">
              <Reply class="size-3" /> {{ t('авто-ответ') }} </span>
          </div>
        </div>
        <ButtonGroup v-if="canManage" :attached="false" class="shrink-0 gap-0.5" :aria-label="t('Действия с привязкой {v0}', { v0: b.address })">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="shrink-0 text-muted-foreground hover:text-foreground"
            :class="b.isActive ? 'text-primary hover:text-primary' : ''"
            :disabled="pendingId === b.id"
            :title="b.isActive ? t('Отключить приём') : t('Включить приём')"
            :aria-label="b.isActive ? t('Отключить приём') : t('Включить приём')"
            @click="toggleActive(b)"
          >
            <Loader2 v-if="pendingId === b.id" class="size-4 animate-spin" />
            <Power v-else class="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="shrink-0 text-muted-foreground hover:text-foreground"
            :title="t('Настроить')"
            :aria-label="t('Настроить')"
            @click="openEdit(b)"
          >
            <Pencil class="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="shrink-0 text-muted-foreground hover:bg-[var(--v5b-destructive-soft-bg)] hover:text-[var(--v5b-destructive-soft-fg)]"
            :disabled="pendingId === b.id"
            :title="t('Удалить')"
            :aria-label="t('Удалить')"
            @click="remove(b)"
          >
            <Trash2 class="size-4" />
          </Button>
        </ButtonGroup>
      </li>
    </ul>

    <!-- ===== Диалог привязки ===== -->
    <Dialog v-if="canManage" v-model:open="dialogOpen">
      <DialogContent class="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{{ isEdit ? t('Настроить привязку') : t('Привязать адрес') }}</DialogTitle>
          <DialogDescription> {{ t('Письмо на этот адрес попадёт в ленту выбранной записи.') }} </DialogDescription>
        </DialogHeader>

        <div class="space-y-4 py-1">
          <div class="space-y-1.5">
            <Label for="bind-address" class="text-xs font-medium text-muted-foreground">{{ t('Адрес') }}</Label>
            <Input id="bind-address" v-model="form.address" placeholder="support@company.ru" />
          </div>

          <!-- Целевая запись -->
          <div class="space-y-1.5">
            <Label class="text-xs font-medium text-muted-foreground">{{ t('Запись') }}</Label>
            <div
              v-if="form.targetId != null"
              class="flex items-center gap-2 rounded-md border border-border px-2.5 py-2"
            >
              <span class="min-w-0 flex-1 truncate text-sm text-foreground">{{ form.targetTitle }}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :title="t('Выбрать другую')"
                :aria-label="t('Выбрать другую')"
                @click="form.targetId = null; form.targetTitle = ''"
              >
                <X class="size-3.5" />
              </Button>
            </div>
            <template v-else>
              <div class="relative">
                <Search class="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  class="pl-8"
                  :placeholder="t('Поиск записи по названию…')"
                  :model-value="query"
                  @update:model-value="onQuery(String($event ?? ''))"
                />
              </div>
              <ul v-if="hits.length" class="max-h-48 space-y-0.5 overflow-y-auto rounded-md border border-border p-1">
                <li v-for="h in hits" :key="h.id">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    class="h-auto w-full justify-start gap-2 rounded px-2 py-1.5 text-left font-normal"
                    @click="pickTarget(h)"
                  >
                    <span class="min-w-0 flex-1 truncate text-sm text-foreground">{{ h.title }}</span>
                    <span class="shrink-0 text-[11px] text-muted-foreground">{{ h.objectTypeName }}</span>
                  </Button>
                </li>
              </ul>
              <p v-else-if="searching" class="text-xs text-muted-foreground">{{ t('Ищем…') }}</p>
            </template>
          </div>

          <!-- Белый список -->
          <div class="space-y-1.5">
            <Label for="bind-senders" class="text-xs font-medium text-muted-foreground"> {{ t('Принимать только от (через запятую)') }} </Label>
            <Input id="bind-senders" v-model="form.senders" :placeholder="t('Пусто — принимать от всех')" />
            <p class="text-xs text-muted-foreground"> {{ t('Письмо от постороннего в запись не попадёт вовсе.') }} </p>
          </div>

          <label class="flex items-start gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              class="mt-0.5 size-4 rounded border-border"
              :checked="form.asComment"
              @change="form.asComment = ($event.target as HTMLInputElement).checked"
            />
            <span> {{ t('Класть тело комментарием') }} <span class="block text-xs text-muted-foreground"> {{ t('В ленте будет тот же текст, но в фильтрах и хронике он пройдёт как комментарий, а не письмо.') }} </span>
            </span>
          </label>

          <!-- Авто-ответ -->
          <div class="space-y-2 rounded-lg border border-border p-3">
            <label class="flex items-start gap-2 text-sm text-foreground">
              <input
                type="checkbox"
                class="mt-0.5 size-4 rounded border-border"
                :checked="form.autoReplyOn"
                @change="form.autoReplyOn = ($event.target as HTMLInputElement).checked"
              />
              <span> {{ t('Отвечать отправителю') }} <span class="block text-xs text-muted-foreground"> {{ t('Ответ уходит с адреса привязки — для него нужен заведённый почтовый ящик. Одному отправителю отвечаем не чаще раза в сутки.') }} </span>
              </span>
            </label>
            <template v-if="form.autoReplyOn">
              <Input v-model="form.autoReplySubject" :placeholder="t('Тема — пусто: «Re: тема входящего»')" />
              <textarea
                v-model="form.autoReplyText"
                rows="3"
                class="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                :placeholder="t('Текст ответа')"
              ></textarea>
              <p v-if="!form.autoReplyText.trim()" class="text-xs text-destructive"> {{ t('Без текста отвечать нечем.') }} </p>
            </template>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" size="default" :disabled="saving" @click="dialogOpen = false">{{ t('Отмена') }}</Button>
          <Button type="button" variant="default" size="default" :disabled="!canSave || saving" @click="save">
            <Loader2 v-if="saving" class="size-4 animate-spin" /> {{ t('Сохранить') }} </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>
