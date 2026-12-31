<script setup lang="ts">
// Репозитории Git и журнал вебхука GitLab (GitLab #162, #163).
//
// Адрес сервера и путь проекта — одна настройка, из которой строятся все ссылки
// на коммиты, MR и пайплайны в задачах: сервер переехал — правится здесь, а не
// в тысяче карточек. Секреты вебхука (signing token, X-Gitlab-Token) вводятся
// здесь же и наружу не отдаются никогда: видно только «задан / не задан».
// Журнал — каждая доставка вебхука: что пришло, применилось ли, ошибка и
// «Повторить». Сломанные собраны отдельно: среди последних пятидесяти их не видно.
import { computed, onMounted, ref } from 'vue';
import { api, type GitEventRow, type GitRepoSetting } from '../../api';
import { confirmAction } from '@/lib/action-help';
import { toast } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loader2, RefreshCw } from '@/components/icons';
import { t, intlLocale } from '@/i18n';

const repos = ref<GitRepoSetting[]>([]);
const events = ref<GitEventRow[]>([]);
const failedEvents = ref<GitEventRow[]>([]);
const onlyFailed = ref(false);
const retrying = ref(false);
const retryingIds = ref<ReadonlySet<number>>(new Set());
const shown = computed(() => (onlyFailed.value ? failedEvents.value : events.value));
/** Сервер отдаёт не больше этого числа строк: дальше счёт неточный, и так и написано. */
const FAILED_LIMIT = 200;
const failedCount = computed(() => (failedEvents.value.length >= FAILED_LIMIT ? `${FAILED_LIMIT}+` : String(failedEvents.value.length)));
const loading = ref(false);
const editing = ref<number | null>(null);
const draft = ref({ baseUrl: '', projectPath: '', defaultBranch: '', signingSecret: '', token: '' });
const busy = ref(false);

function message(e: unknown): string {
  return e instanceof Error ? e.message : t('Непредвиденная ошибка');
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    [repos.value, events.value, failedEvents.value] = await Promise.all([
      api.gitRepos(), api.gitEvents(50), api.gitEvents(FAILED_LIMIT, true),
    ]);
  } catch (e) {
    toast.error(message(e));
  } finally {
    loading.value = false;
  }
}
onMounted(load);

function startEdit(r: GitRepoSetting): void {
  editing.value = r.id;
  draft.value = { baseUrl: r.baseUrl, projectPath: r.projectPath, defaultBranch: r.defaultBranch ?? '', signingSecret: '', token: '' };
}

async function save(r: GitRepoSetting): Promise<void> {
  busy.value = true;
  try {
    const patch: Parameters<typeof api.updateGitRepo>[1] = {
      baseUrl: draft.value.baseUrl, projectPath: draft.value.projectPath,
      defaultBranch: draft.value.defaultBranch.trim() || null,
    };
    // Пустое поле секрета — «не менять»: значение сервер не отдаёт, показать нечего.
    if (draft.value.signingSecret.trim()) patch.signingSecret = draft.value.signingSecret.trim();
    if (draft.value.token.trim()) patch.token = draft.value.token.trim();
    await api.updateGitRepo(r.id, patch);
    editing.value = null;
    toast.success(t('Репозиторий сохранён — ссылки в задачах строятся по новому адресу'));
    await load();
  } catch (e) {
    toast.error(message(e));
  } finally {
    busy.value = false;
  }
}

async function clearSecret(r: GitRepoSetting, which: 'signingSecret' | 'token'): Promise<void> {
  const label = which === 'signingSecret' ? 'Signing token' : 'X-Gitlab-Token';
  const ok = await confirmAction(
    t('Снять секрет «{v0}» у репозитория {v1}?', { v0: label, v1: r.projectPath }),
    {
      effect: t('Персональный секрет репозитория будет удалён; начнут действовать общие настройки из окружения сервера.'),
      scope: t('Репозиторий {v0}/{v1}.', { v0: r.baseUrl, v1: r.projectPath }),
      undo: t('Задайте новый секрет в редактировании репозитория.'),
    },
    { destructive: true, confirmLabel: t('Снять') },
  );
  if (!ok) return;
  try {
    await api.updateGitRepo(r.id, { [which]: null });
    toast.success(t('Секрет снят — действуют общие из окружения сервера'));
    await load();
  } catch (e) {
    toast.error(message(e));
  }
}

async function makePrimary(r: GitRepoSetting): Promise<void> {
  try {
    await api.updateGitRepo(r.id, { isPrimary: true });
    await load();
  } catch (e) {
    toast.error(message(e));
  }
}

async function retry(ev: GitEventRow): Promise<void> {
  if (retrying.value || retryingIds.value.has(ev.id)) return;
  retryingIds.value = new Set([...retryingIds.value, ev.id]);
  try {
    const { result } = await api.retryGitEvent(ev.id);
    toast[result === 'applied' ? 'success' : 'error'](result === 'applied' ? t('Событие обработано') : t('Снова не вышло — ошибка в журнале'));
    await load();
  } catch (e) {
    toast.error(message(e));
  } finally {
    const next = new Set(retryingIds.value);
    next.delete(ev.id);
    retryingIds.value = next;
  }
}

async function retryFailed(): Promise<void> {
  if (retrying.value || retryingIds.value.size > 0) return;
  retrying.value = true;
  try {
    const { applied, left } = await api.retryFailedGitEvents();
    const text = t('Обработано: {v0}. Осталось с ошибкой: {v1}', { v0: applied, v1: left });
    toast[left ? 'error' : 'success'](text);
    await load();
  } catch (e) {
    toast.error(message(e));
  } finally {
    retrying.value = false;
  }
}

const when = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
const webhookUrl = typeof window !== 'undefined'
  ? `${window.location.origin}/api/inbound/gitlab/webhook`
  : '/api/inbound/gitlab/webhook';
</script>

<template>
  <div class="space-y-6 text-sm">
    <section class="space-y-2">
      <div class="flex items-center justify-between">
        <h3 class="font-medium">{{ t('Репозитории') }}</h3>
        <Button variant="ghost" size="sm" :disabled="loading" @click="load">
          <Loader2 v-if="loading" class="size-4 animate-spin" /><RefreshCw v-else class="size-4" /> {{ t('Обновить') }} </Button>
      </div>
      <p class="text-xs text-muted-foreground"> {{ t('Вебхук GitLab: адрес') }} <code>{{ webhookUrl }}</code>{{ t(', события Push, Merge request, Pipeline, Deployment. Signing token задаётся здесь или в окружении сервера (GITLAB_WEBHOOK_SIGNING_TOKEN).') }} </p>
      <div v-if="!repos.length && !loading" class="text-muted-foreground">{{ t('Репозиториев пока нет — появятся с первым событием вебхука.') }}</div>
      <div v-for="r in repos" :key="r.id" class="rounded-md border border-border p-3">
        <template v-if="editing !== r.id">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-mono">{{ r.baseUrl }}/{{ r.projectPath }}</span>
            <span v-if="r.isPrimary" class="rounded bg-primary/10 px-1.5 py-px text-xs text-primary">{{ t('основной') }}</span>
            <span class="text-xs text-muted-foreground">{{ r.provider }}{{ r.externalId ? ` · id ${r.externalId}` : '' }}</span>
            <span v-if="r.defaultBranch" class="font-mono text-xs text-muted-foreground">{{ t('ветка') }} {{ r.defaultBranch }}</span>
            <span class="flex-1"></span>
            <Button v-if="!r.isPrimary" variant="ghost" size="sm" @click="makePrimary(r)">{{ t('Сделать основным') }}</Button>
            <Button variant="outline" size="sm" @click="startEdit(r)">{{ t('Изменить') }}</Button>
          </div>
          <div class="mt-1 flex flex-wrap gap-3 text-xs text-muted-foreground">
            <span>Signing token: {{ r.hasSigningSecret ? t('задан') : t('не задан') }}
              <Button v-if="r.hasSigningSecret" type="button" variant="link" size="xs" class="h-auto min-h-6 px-1 py-0 align-baseline text-xs font-normal text-muted-foreground underline hover:text-foreground" @click="clearSecret(r, 'signingSecret')">{{ t('снять') }}</Button></span>
            <span>X-Gitlab-Token: {{ r.hasToken ? t('задан') : t('не задан') }}
              <Button v-if="r.hasToken" type="button" variant="link" size="xs" class="h-auto min-h-6 px-1 py-0 align-baseline text-xs font-normal text-muted-foreground underline hover:text-foreground" @click="clearSecret(r, 'token')">{{ t('снять') }}</Button></span>
          </div>
        </template>
        <form v-else class="grid gap-2 sm:grid-cols-2" @submit.prevent="save(r)">
          <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Адрес сервера') }}</span>
            <Input v-model="draft.baseUrl" placeholder="https://git.example.ru" /></label>
          <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Путь проекта') }}</span>
            <Input v-model="draft.projectPath" :placeholder="t('группа/проект')" /></label>
          <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Основная ветка (по ней считаются выкладки)') }}</span>
            <Input v-model="draft.defaultBranch" placeholder="main" /></label>
          <span></span>
          <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('Signing token (whsec_…) — пусто: не менять') }}</span>
            <Input v-model="draft.signingSecret" type="password" autocomplete="off" /></label>
          <label class="space-y-1"><span class="text-xs text-muted-foreground">{{ t('X-Gitlab-Token — пусто: не менять') }}</span>
            <Input v-model="draft.token" type="password" autocomplete="off" /></label>
          <div class="flex gap-2 sm:col-span-2">
            <Button type="submit" size="sm" :disabled="busy">{{ t('Сохранить') }}</Button>
            <Button type="button" variant="ghost" size="sm" @click="editing = null">{{ t('Отмена') }}</Button>
          </div>
        </form>
      </div>
    </section>

    <section class="space-y-2">
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="mr-2 font-medium">{{ t('Журнал событий вебхука') }}</h3>
        <Button :variant="onlyFailed ? 'ghost' : 'outline'" size="sm" :aria-pressed="!onlyFailed" @click="onlyFailed = false">{{ t('Последние') }}</Button>
        <Button :variant="onlyFailed ? 'outline' : 'ghost'" size="sm" :aria-pressed="onlyFailed" data-test="events-failed" @click="onlyFailed = true">{{ t('С ошибкой ·') }} {{ failedCount }}</Button>
        <span class="flex-1"></span>
        <Button v-if="onlyFailed && failedEvents.length" variant="outline" size="sm" :disabled="retrying || retryingIds.size > 0" data-test="events-retry-all" @click="retryFailed">
          <Loader2 v-if="retrying" class="size-4 animate-spin" /> {{ t('Повторить все') }} </Button>
      </div>
      <p v-if="onlyFailed && failedEvents.length" class="text-xs text-muted-foreground"> {{ t('«Повторить все» разбирает до 50 событий за раз, старые первыми. Что не вышло, останется здесь с причиной.') }} </p>
      <div v-if="!shown.length" class="text-muted-foreground">{{ onlyFailed ? t('Событий с ошибкой нет.') : t('Событий ещё не было.') }}</div>
      <div v-else class="overflow-x-auto rounded-md border border-border">
        <table class="w-full text-xs">
          <thead class="bg-table-header text-left text-muted-foreground">
            <tr><th class="px-2 py-1">№</th><th class="px-2 py-1">{{ t('Пришло') }}</th><th class="px-2 py-1">{{ t('Событие') }}</th>
              <th class="px-2 py-1">{{ t('Репозиторий') }}</th><th class="px-2 py-1">{{ t('Итог') }}</th><th class="px-2 py-1"></th></tr>
          </thead>
          <tbody>
            <tr v-for="ev in shown" :key="ev.id" class="border-t border-border/60">
              <td class="px-2 py-1 tabular-nums">{{ ev.id }}</td>
              <td class="px-2 py-1 whitespace-nowrap">{{ when(ev.receivedAt) }}</td>
              <td class="px-2 py-1">{{ ev.name || ev.kind }}</td>
              <td class="px-2 py-1 font-mono">{{ ev.repo ?? '—' }}</td>
              <td class="px-2 py-1">
                <span v-if="ev.appliedAt" class="text-status-success-fg">{{ t('обработано') }}</span>
                <span v-else-if="ev.error" class="text-destructive" :title="ev.error">{{ t('ошибка (') }}{{ ev.attempts }}): {{ ev.error }}</span>
                <span v-else class="text-muted-foreground">{{ t('в очереди') }}</span>
              </td>
              <td class="px-2 py-1 text-right">
                <Button
                  v-if="!ev.appliedAt"
                  variant="ghost"
                  size="sm"
                  :disabled="retrying || retryingIds.has(ev.id)"
                  :data-test="`event-retry-${ev.id}`"
                  @click="retry(ev)"
                >
                  <Loader2 v-if="retryingIds.has(ev.id)" class="size-3.5 animate-spin" />
                  {{ t('Повторить') }}
                </Button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>
