<script setup lang="ts">
// Панель под статьёй базы знаний: «Ознакомлен», ролевые наборы новичка (#438)
// и обратная связь «Помогло» / «Устарело» со списком замечаний и статистикой (#439).
import { computed, reactive, ref, watch } from 'vue';
import { api, type WikiPageMeta } from '../api';
import type {
  KbAckRequestMode,
  KbFeedbackStatsResult,
  KbOnboardingPackItem,
  KbPageAckSummary,
  KbPageFeedbackSummary,
} from '../api/kb-engagement';
import type { KbSpace } from '../api/kb';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Check,
  CheckCircle2,
  Flag,
  Loader2,
  Plus,
  Trash2,
  UserCheck,
  Users,
} from '@/components/icons';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { confirmAction } from '@/lib/action-help';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Progress } from '@/components/ui/progress';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Textarea } from '@/components/ui/textarea';
import { Toolbar, ToolbarGroup } from '@/components/ui/toolbar';
import { toast } from '@/components/ui/sonner';
import DevSelect from '../dev/DevSelect.vue';
import DevTag from '../dev/DevTag.vue';
import { dayWithYear } from '../dev/dev-dates';
import { t, intlLocale } from '@/i18n';

const props = defineProps<{
  pageId: number;
  pageTitle?: string;
  space?: KbSpace;
  users?: ReadonlyArray<{ id: number; name: string }>;
  pages?: readonly WikiPageMeta[];
}>();

const emit = defineEmits<{
  (e: 'open-page', pageId: number, space: KbSpace): void;
}>();

const ack = ref<KbPageAckSummary | null>(null);
const feedback = ref<KbPageFeedbackSummary | null>(null);
const loading = ref(false);
const error = ref('');
const busy = ref<string | null>(null);

// Поповер «Устарело»
const outdatedOpen = ref(false);
const outdatedComment = ref('');

// Диалог управления ознакомлениями
const ackDialogOpen = ref(false);
const ackSelectedUsers = ref<number[]>([]);
const ackNote = ref('');
const ackRequestMode = ref<KbAckRequestMode>('add');

// Диалог наборов новичка
const packsDialogOpen = ref(false);
const packsLoading = ref(false);
const packs = ref<KbOnboardingPackItem[]>([]);
const packsCanManage = ref(false);
const packsRoleFilter = ref<string>('');
const packFormOpen = ref(false);
const editingPackId = ref<number | null>(null);
const editingPackInitialPageIds = ref<number[]>([]);
const editingPackExtraPages = ref<Array<{ id: number; title: string }>>([]);
const packDraft = reactive<{ roleKey: string; title: string; pageIds: number[] }>({
  roleKey: '',
  title: '',
  pageIds: [],
});

// Диалог качества статей
const statsDialogOpen = ref(false);
const statsLoading = ref(false);
const stats = ref<KbFeedbackStatsResult | null>(null);

let loadGen = 0;

async function loadEngagement(): Promise<void> {
  if (!api.kbEngagement?.getPageEngagement) {
    ack.value = null;
    feedback.value = null;
    return;
  }
  const gen = ++loadGen;
  loading.value = true;
  error.value = '';
  try {
    const res = await api.kbEngagement.getPageEngagement(props.pageId);
    if (gen !== loadGen) return;
    ack.value = res.acknowledgements;
    feedback.value = res.feedback;
  } catch (e) {
    if (gen === loadGen) {
      error.value = e instanceof Error ? e.message : t('Не удалось загрузить отметки статьи');
    }
  } finally {
    if (gen === loadGen) loading.value = false;
  }
}

watch(
  () => props.pageId,
  () => {
    ack.value = null;
    feedback.value = null;
    error.value = '';
    outdatedOpen.value = false;
    outdatedComment.value = '';
    ackDialogOpen.value = false;
    ackSelectedUsers.value = [];
    ackNote.value = '';
    ackRequestMode.value = 'add';
    packsDialogOpen.value = false;
    packFormOpen.value = false;
    editingPackInitialPageIds.value = [];
    editingPackExtraPages.value = [];
    statsDialogOpen.value = false;
    void loadEngagement();
  },
  { immediate: true },
);

const latestAck = computed(() => ack.value?.latestRequest ?? null);
const ackHistory = computed(() => ack.value?.history ?? []);
const myPendingRequestId = computed(() => ack.value?.myPendingRequestId ?? latestAck.value?.id);
const myPendingRevision = computed(() => ack.value?.myPendingRevision ?? latestAck.value?.revisionVersion ?? 1);
const myPendingNote = computed(() => {
  if (ack.value?.myPendingNote !== undefined) return ack.value.myPendingNote;
  return latestAck.value?.note ?? '';
});
const activeReceipts = computed(() => ack.value?.activeReceipts ?? latestAck.value?.receipts ?? []);
const ackTotalCount = computed(() => ack.value?.totalCount ?? latestAck.value?.totalCount ?? 0);
const ackAcknowledgedCount = computed(() => ack.value?.acknowledgedCount ?? latestAck.value?.acknowledgedCount ?? 0);
const ackPendingCount = computed(() => ack.value?.pendingCount ?? latestAck.value?.pendingCount ?? 0);
const ackPercent = computed(() => {
  if (ackTotalCount.value === 0) return 0;
  return Math.round((ackAcknowledgedCount.value / ackTotalCount.value) * 100);
});
const ackRequestModeOptions = computed<ReadonlyArray<SegmentedOption<KbAckRequestMode>>>(() => {
  const rev = latestAck.value?.revisionVersion ?? 1;
  return [
    { value: 'add', label: t('Добавить к ред. {v0}', { v0: rev }), testId: 'kb-ack-mode-add' },
    { value: 'new_revision', label: t('Новая ред. {v0}', { v0: rev + 1 }), testId: 'kb-ack-mode-new-rev' },
  ];
});

const selectablePages = computed(() => {
  const base = (props.pages ?? [])
    .filter((p) => p.kind === 'page' && !p.archivedAt)
    .map((p) => ({ id: p.id, title: p.title }));
  const seen = new Set(base.map((p) => p.id));
  for (const extra of editingPackExtraPages.value) {
    if (!seen.has(extra.id)) {
      seen.add(extra.id);
      base.push(extra);
    }
  }
  return base;
});

const roleFilterOptions = computed<Array<{ value: string; label: string }>>(() => {
  const roles = [...new Set(packs.value.map((p) => p.roleKey))].sort((a, b) => a.localeCompare(b, intlLocale()));
  return [
    { value: '', label: t('Все роли') },
    ...roles.map((r) => ({ value: r, label: r })),
  ];
});

const filteredPacks = computed(() =>
  packsRoleFilter.value
    ? packs.value.filter((p) => p.roleKey === packsRoleFilter.value)
    : packs.value,
);

async function markHelpful(): Promise<void> {
  if (busy.value || !api.kbEngagement?.submitFeedback) return;
  busy.value = 'helpful';
  try {
    await api.kbEngagement.submitFeedback(props.pageId, { kind: 'helpful' });
    toast.success(t('Спасибо за отметку!'));
    await loadEngagement();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить отметку'));
  } finally {
    busy.value = null;
  }
}

async function submitOutdated(): Promise<void> {
  const comment = outdatedComment.value.trim();
  if (!comment || busy.value || !api.kbEngagement?.submitFeedback) return;
  busy.value = 'outdated';
  try {
    await api.kbEngagement.submitFeedback(props.pageId, { kind: 'outdated', comment });
    outdatedComment.value = '';
    outdatedOpen.value = false;
    toast.success(t('Замечание отправлено автору статьи'));
    await loadEngagement();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось отправить замечание'));
  } finally {
    busy.value = null;
  }
}

async function resolveOutdated(feedbackId: number): Promise<void> {
  if (busy.value || !api.kbEngagement?.resolveFeedback) return;
  busy.value = `resolve:${feedbackId}`;
  try {
    await api.kbEngagement.resolveFeedback(feedbackId);
    toast.success(t('Замечание закрыто'));
    await loadEngagement();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось закрыть замечание'));
  } finally {
    busy.value = null;
  }
}

async function confirmAcknowledge(): Promise<void> {
  if (busy.value || !api.kbEngagement?.acknowledge) return;
  busy.value = 'ack';
  try {
    const updated = await api.kbEngagement.acknowledge(props.pageId, myPendingRequestId.value);
    ack.value = updated;
    toast.success(t('Ознакомление подтверждено'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось подтвердить ознакомление'));
  } finally {
    busy.value = null;
  }
}

function toggleAckUser(userId: number, checked: boolean): void {
  if (checked) {
    if (!ackSelectedUsers.value.includes(userId)) ackSelectedUsers.value = [...ackSelectedUsers.value, userId];
  } else {
    ackSelectedUsers.value = ackSelectedUsers.value.filter((id) => id !== userId);
  }
}

async function submitAckRequest(): Promise<void> {
  if (!ackSelectedUsers.value.length || busy.value || !api.kbEngagement?.requestAcknowledgements) return;
  busy.value = 'ack-req';
  try {
    const mode: KbAckRequestMode = latestAck.value ? ackRequestMode.value : 'new_revision';
    const created = await api.kbEngagement.requestAcknowledgements(props.pageId, {
      userIds: ackSelectedUsers.value,
      note: ackNote.value.trim(),
      mode,
    });
    ackSelectedUsers.value = [];
    ackNote.value = '';
    ackRequestMode.value = 'add';
    toast.success(t('Запрошено ознакомление (ред. {v0})', { v0: created.revisionVersion }));
    await loadEngagement();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось отправить запрос на ознакомление'));
  } finally {
    busy.value = null;
  }
}

async function openPacksDialog(): Promise<void> {
  packsDialogOpen.value = true;
  if (!api.kbEngagement?.listOnboardingPacks) return;
  packsLoading.value = true;
  try {
    const res = await api.kbEngagement.listOnboardingPacks();
    packs.value = res.items;
    packsCanManage.value = res.canManage;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось загрузить наборы новичка'));
  } finally {
    packsLoading.value = false;
  }
}

function startNewPack(): void {
  editingPackId.value = null;
  editingPackInitialPageIds.value = [];
  editingPackExtraPages.value = [];
  packDraft.roleKey = '';
  packDraft.title = '';
  packDraft.pageIds = [props.pageId];
  packFormOpen.value = true;
}

function startEditPack(pack: KbOnboardingPackItem): void {
  editingPackId.value = pack.id;
  editingPackInitialPageIds.value = [...pack.pageIds];
  editingPackExtraPages.value = pack.pages.map((p) => ({ id: p.id, title: p.title }));
  packDraft.roleKey = pack.roleKey;
  packDraft.title = pack.title;
  packDraft.pageIds = [...pack.pageIds];
  packFormOpen.value = true;
}

function togglePackPage(pid: number, checked: boolean): void {
  if (checked) {
    if (!packDraft.pageIds.includes(pid)) packDraft.pageIds = [...packDraft.pageIds, pid];
  } else {
    packDraft.pageIds = packDraft.pageIds.filter((id) => id !== pid);
  }
}

async function savePack(): Promise<void> {
  if (!packDraft.roleKey.trim() || !packDraft.title.trim() || busy.value) return;
  busy.value = 'pack-save';
  try {
    if (editingPackId.value != null) {
      const pageIdsChanged = packDraft.pageIds.length !== editingPackInitialPageIds.value.length
        || packDraft.pageIds.some((id, idx) => id !== editingPackInitialPageIds.value[idx]);
      const patch: { roleKey: string; title: string; pageIds?: number[] } = {
        roleKey: packDraft.roleKey.trim(),
        title: packDraft.title.trim(),
      };
      if (pageIdsChanged) {
        patch.pageIds = packDraft.pageIds;
      }
      await api.kbEngagement.updateOnboardingPack(editingPackId.value, patch);
      toast.success(t('Набор обновлён'));
    } else {
      await api.kbEngagement.createOnboardingPack({
        roleKey: packDraft.roleKey.trim(),
        title: packDraft.title.trim(),
        pageIds: packDraft.pageIds,
      });
      toast.success(t('Набор новичка создан'));
    }
    packFormOpen.value = false;
    await openPacksDialog();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить набор'));
  } finally {
    busy.value = null;
  }
}

async function removePack(pack: KbOnboardingPackItem): Promise<void> {
  if (busy.value) return;
  const ok = await confirmAction(t('Удалить набор новичка «{v0}»?', { v0: pack.title }), {
    effect: t('Набор статей исчезнет из списка обучения новичков.'),
    scope: t('Набор «{v0}» ({v1}). Сами статьи базы знаний не удаляются.', { v0: pack.title, v1: pack.roleKey }),
    undo: t('Восстановления нет — набор придётся собрать заново.'),
  }, { confirmLabel: t('Удалить'), destructive: true });
  if (!ok) return;
  busy.value = `pack-del:${pack.id}`;
  try {
    await api.kbEngagement.deleteOnboardingPack(pack.id);
    toast.success(t('Набор удалён'));
    await openPacksDialog();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить набор'));
  } finally {
    busy.value = null;
  }
}

async function openStatsDialog(): Promise<void> {
  statsDialogOpen.value = true;
  if (!api.kbEngagement?.feedbackStats) return;
  statsLoading.value = true;
  try {
    stats.value = await api.kbEngagement.feedbackStats({ space: props.space ?? 'all', limit: 40 });
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось загрузить статистику статей'));
  } finally {
    statsLoading.value = false;
  }
}

function navigateToPage(id: number, space: KbSpace): void {
  packsDialogOpen.value = false;
  statsDialogOpen.value = false;
  emit('open-page', id, space);
}
</script>

<template>
  <div v-if="ack || feedback || error" class="shrink-0 space-y-2" data-test="kb-article-footer">
    <!-- Баннер обязательного ознакомления -->
    <Banner
      v-if="ack?.myPending && (latestAck || ack?.myPendingRequestId != null)"
      tone="info"
      :title="t('Требуется ознакомиться со статьёй (ред. {v0})', { v0: myPendingRevision })"
      class="py-2 text-xs"
      data-test="kb-ack-banner"
    >
      <p v-if="myPendingNote">{{ myPendingNote }}</p>
      <template #actions>
        <Button
          type="button"
          variant="default"
          size="xs"
          :disabled="busy === 'ack'"
          data-test="kb-ack-confirm-btn"
          @click="confirmAcknowledge"
        >
          <Check class="size-3.5" aria-hidden="true" /> {{ t('Ознакомлен') }} </Button>
      </template>
    </Banner>

    <!-- Главная нижняя полоса обратной связи и инструментов БЗ -->
    <Toolbar :aria-label="t('Обратная связь и инструменты статьи')" class="justify-between px-3 py-2">
      <ToolbarGroup>
        <span class="mr-1 text-xs text-muted-foreground">{{ t('Статья помогла?') }}</span>
        <Button
          type="button"
          size="xs"
          :variant="feedback?.userMarkedHelpful ? 'default' : 'outline'"
          :selected="Boolean(feedback?.userMarkedHelpful)"
          :aria-pressed="Boolean(feedback?.userMarkedHelpful)"
          class="gap-1"
          :disabled="busy === 'helpful'"
          data-test="kb-helpful-btn"
          @click="markHelpful"
        >
          <CheckCircle2 class="size-3.5" aria-hidden="true" />
          <span>{{ t('Помогло') }}</span>
          <span v-if="feedback && feedback.helpfulCount > 0" class="tabular-nums opacity-85">
            ({{ feedback.helpfulCount }})
          </span>
        </Button>

        <Popover v-model:open="outdatedOpen">
          <PopoverTrigger as-child>
            <Button
              type="button"
              size="xs"
              variant="outline"
              class="gap-1"
              data-test="kb-outdated-btn"
            >
              <Flag class="size-3.5" aria-hidden="true" />
              <span>{{ t('Устарело') }}</span>
              <span v-if="feedback && feedback.openOutdatedCount > 0" class="tabular-nums text-status-warning-fg">
                ({{ feedback.openOutdatedCount }})
              </span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" class="w-80 space-y-2.5 p-3">
            <p class="text-xs font-semibold text-foreground">{{ t('Сообщить об устаревшей информации') }}</p>
            <p class="text-xs text-muted-foreground"> {{ t('Автор статьи получит уведомление и сможет актуализировать материал.') }} </p>
            <Textarea
              v-model="outdatedComment"
              rows="3"
              maxlength="2000"
              :placeholder="t('Кратко напишите, что именно устарело или не сработало…')"
              class="text-xs"
              data-test="kb-outdated-comment"
            />
            <div class="flex justify-end gap-1.5">
              <Button type="button" size="xs" variant="ghost" @click="outdatedOpen = false"> {{ t('Отмена') }} </Button>
              <Button
                type="button"
                size="xs"
                variant="default"
                :disabled="!outdatedComment.trim() || busy === 'outdated'"
                data-test="kb-outdated-submit"
                @click="submitOutdated"
              > {{ t('Отправить') }} </Button>
            </div>
          </PopoverContent>
        </Popover>
      </ToolbarGroup>

      <ToolbarGroup align="end">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          class="gap-1.5"
          data-test="kb-ack-manage-btn"
          @click="ackDialogOpen = true"
        >
          <UserCheck class="size-3.5" aria-hidden="true" />
          <span v-if="ackTotalCount > 0"> {{ t('Ознакомлены:') }} {{ ackAcknowledgedCount }} {{ t('из') }} {{ ackTotalCount }}
          </span>
          <span v-else>{{ t('Ознакомление') }}</span>
        </Button>

        <Button
          type="button"
          size="xs"
          variant="ghost"
          class="gap-1.5"
          data-test="kb-packs-btn"
          @click="openPacksDialog"
        >
          <BookOpen class="size-3.5" aria-hidden="true" />
          <span>{{ t('Наборы новичка') }}</span>
        </Button>

        <Button
          type="button"
          size="xs"
          variant="ghost"
          class="gap-1.5"
          data-test="kb-stats-btn"
          @click="openStatsDialog"
        >
          <BarChart3 class="size-3.5" aria-hidden="true" />
          <span>{{ t('Качество') }}</span>
        </Button>
      </ToolbarGroup>
    </Toolbar>

    <p v-if="error" role="alert" class="text-xs text-status-danger-fg">{{ error }}</p>

    <!-- Панель открытых замечаний «Устарело» для владельца / читателей -->
    <section
      v-if="feedback && feedback.openOutdated.length > 0"
      class="rounded-lg border border-status-warning-border bg-status-warning-bg/50 px-3 py-2.5"
      :aria-label="t('Открытые замечания об устаревании')"
      data-test="kb-outdated-panel"
    >
      <div class="mb-2 flex items-center gap-1.5 text-xs font-semibold text-status-warning-fg">
        <AlertTriangle class="size-3.5 shrink-0" aria-hidden="true" />
        <span>{{ t('Есть замечания «Устарело» (') }}{{ feedback.openOutdated.length }})</span>
      </div>
      <ul class="space-y-1.5">
        <li
          v-for="item in feedback.openOutdated"
          :key="item.id"
          class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-background/90 px-2.5 py-2 text-xs"
          :data-test="`kb-outdated-item-${item.id}`"
        >
          <div class="min-w-0 flex-1">
            <p class="font-medium text-foreground">{{ item.comment }}</p>
            <p class="mt-0.5 text-xs text-muted-foreground">
              {{ item.userName }} · {{ dayWithYear(item.createdAt) }}
            </p>
          </div>
          <Button
            v-if="feedback.canResolve"
            type="button"
            size="xs"
            variant="outline"
            class="shrink-0"
            :disabled="busy === `resolve:${item.id}`"
            :data-test="`kb-resolve-btn-${item.id}`"
            @click="resolveOutdated(item.id)"
          >
            <Check class="size-3.5" aria-hidden="true" /> {{ t('Исправлено') }} </Button>
        </li>
      </ul>
    </section>

    <!-- Диалог ознакомлений (#438) -->
    <Dialog v-model:open="ackDialogOpen">
      <DialogContent class="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <div class="space-y-4" data-test="kb-ack-dialog">
          <DialogHeader>
            <DialogTitle>{{ t('Ознакомление со статьёй') }}</DialogTitle>
          </DialogHeader>

          <div class="space-y-4 text-sm">
          <div v-if="latestAck" class="space-y-2 rounded-lg border border-border p-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-xs font-semibold text-foreground"> {{ t('Редакция') }} {{ latestAck.revisionVersion }} · {{ dayWithYear(latestAck.requestedAt) }}
              </span>
              <DevTag small :tone="ackPendingCount === 0 ? 'success' : 'info'" data-test="kb-ack-summary-count">
                {{ ackAcknowledgedCount }} {{ t('из') }} {{ ackTotalCount }}
              </DevTag>
            </div>
            <p v-if="latestAck.note" class="text-xs text-muted-foreground">{{ latestAck.note }}</p>
            <Progress :model-value="ackPercent" class="h-1.5" :aria-label="t('Ознакомились {v0}%', { v0: ackPercent })" />

            <ul v-if="activeReceipts.length" class="mt-2 max-h-48 divide-y divide-border/60 overflow-y-auto text-xs" data-test="kb-ack-receipts-list">
              <li
                v-for="r in activeReceipts"
                :key="r.userId"
                class="flex items-center justify-between gap-2 py-1.5"
              >
                <span class="flex min-w-0 items-center gap-1.5">
                  <span class="truncate text-foreground">{{ r.userName }}</span>
                  <span
                    v-if="ackHistory.length > 0 && r.revisionVersion != null"
                    class="shrink-0 text-muted-foreground"
                  >({{ t('ред. {v0}', { v0: r.revisionVersion }) }})</span>
                </span>
                <DevTag v-if="r.acknowledgedAt" small tone="success"> {{ t('Ознакомлен ·') }} {{ dayWithYear(r.acknowledgedAt) }}
                </DevTag>
                <DevTag v-else small tone="warning">{{ t('Ожидает') }}</DevTag>
              </li>
            </ul>
          </div>
          <p v-else class="text-xs text-muted-foreground"> {{ t('Для этой статьи ознакомление ещё не запрашивали.') }} </p>

          <details
            v-if="ackHistory.length > 0"
            class="rounded-lg border border-border/80 bg-muted/20 px-3 py-2 text-xs"
            data-test="kb-ack-history"
          >
            <summary class="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
              {{ t('История запросов ({v0})', { v0: ackHistory.length }) }}
            </summary>
            <ul class="mt-2 space-y-2 border-t border-border/60 pt-2">
              <li v-for="hist in ackHistory" :key="hist.id" class="space-y-1">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="font-medium text-foreground">
                    {{ t('Редакция') }} {{ hist.revisionVersion }} · {{ dayWithYear(hist.requestedAt) }}
                  </span>
                  <span class="tabular-nums text-muted-foreground">
                    {{ hist.acknowledgedCount }} {{ t('из') }} {{ hist.totalCount }}
                  </span>
                </div>
                <p v-if="hist.note" class="text-muted-foreground">{{ hist.note }}</p>
              </li>
            </ul>
          </details>

          <div v-if="!ack?.myAcknowledgedAt" class="flex items-center justify-between rounded-md bg-muted/40 px-3 py-2 text-xs">
            <span>{{ t('Вы ещё не отметили ознакомление с этой статьёй.') }}</span>
            <Button type="button" variant="default" size="xs" :disabled="busy === 'ack'" @click="confirmAcknowledge"> {{ t('Ознакомлен') }} </Button>
          </div>

          <form
            v-if="ack?.canRequest"
            class="space-y-2.5 border-t border-border pt-3"
            data-test="kb-ack-request-form"
            @submit.prevent="submitAckRequest"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="text-xs font-semibold text-foreground">
                {{ latestAck && ackRequestMode === 'new_revision'
                  ? t('Запросить повторно после правки (ред. {v0})', { v0: latestAck.revisionVersion + 1 })
                  : t('Запросить ознакомление') }}
              </p>
              <SegmentedControl
                v-if="latestAck"
                v-model="ackRequestMode"
                :options="ackRequestModeOptions"
                mode="toggle"
                size="sm"
                :aria-label="t('Режим запроса ознакомления')"
                data-test="kb-ack-mode-toggle"
              />
            </div>
            <Input
              v-model="ackNote"
              :placeholder="t('Комментарий к запросу (например, что изменилось)…')"
              maxlength="2000"
              class="h-8 text-xs"
            />
            <div v-if="users && users.length" class="max-h-40 space-y-1.5 overflow-y-auto rounded-md border border-border p-2">
              <label
                v-for="u in users"
                :key="u.id"
                class="flex min-h-7 cursor-pointer items-center gap-2 text-xs select-none"
              >
                <Checkbox
                  :model-value="ackSelectedUsers.includes(u.id)"
                  @update:model-value="toggleAckUser(u.id, $event === true)"
                />
                <span>{{ u.name }}</span>
              </label>
            </div>
            <p v-else class="text-xs text-muted-foreground">{{ t('Список сотрудников не загружен.') }}</p>
            <div class="flex justify-end">
              <Button
                type="submit"
                variant="default"
                size="xs"
                :disabled="!ackSelectedUsers.length || busy === 'ack-req'"
                data-test="kb-ack-send-btn"
              >
                <Users class="size-3.5" aria-hidden="true" /> {{ t('Отправить запрос (') }}{{ ackSelectedUsers.length }})
              </Button>
            </div>
          </form>
        </div>

        <DialogFooter>
          <Button type="button" size="sm" variant="outline" @click="ackDialogOpen = false">{{ t('Закрыть') }}</Button>
        </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>

    <!-- Диалог ролевых наборов новичка (#438) -->
    <Dialog v-model:open="packsDialogOpen">
      <DialogContent class="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <div class="space-y-4" data-test="kb-packs-dialog">
          <DialogHeader>
            <DialogTitle>{{ t('Наборы статей для новичка') }}</DialogTitle>
          </DialogHeader>

        <div class="space-y-3 text-sm">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <DevSelect
              v-model="packsRoleFilter"
              :options="roleFilterOptions"
              :aria-label="t('Фильтр по роли')"
              class="h-8 w-48 border-control bg-background text-xs"
            />
            <Button
              v-if="packsCanManage"
              type="button"
              variant="default"
              size="sm"
              data-test="kb-pack-new-btn"
              @click="startNewPack"
            >
              <Plus class="size-3.5" aria-hidden="true" /> {{ t('Новый набор') }} </Button>
          </div>

          <form
            v-if="packFormOpen && packsCanManage"
            class="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3"
            data-test="kb-pack-form"
            @submit.prevent="savePack"
          >
            <div class="grid gap-2 sm:grid-cols-2">
              <Input v-model="packDraft.roleKey" :placeholder="t('Роль (например, dev, support-l1)')" class="h-8 text-xs" />
              <Input v-model="packDraft.title" :placeholder="t('Название набора')" class="h-8 text-xs" />
            </div>
            <div class="max-h-36 space-y-1 overflow-y-auto rounded-md border border-border bg-background p-2">
              <label
                v-for="p in selectablePages"
                :key="p.id"
                class="flex min-h-7 cursor-pointer items-center gap-2 text-xs select-none"
              >
                <Checkbox
                  :model-value="packDraft.pageIds.includes(p.id)"
                  @update:model-value="togglePackPage(p.id, $event === true)"
                />
                <span class="truncate">{{ p.title }}</span>
              </label>
            </div>
            <div class="flex justify-end gap-2">
              <Button type="button" size="xs" variant="ghost" @click="packFormOpen = false"> {{ t('Отмена') }} </Button>
              <Button
                type="submit"
                variant="default"
                size="xs"
                :disabled="!packDraft.roleKey.trim() || !packDraft.title.trim() || busy === 'pack-save'"
              > {{ t('Сохранить набор') }} </Button>
            </div>
          </form>

          <div v-if="packsLoading" class="flex items-center gap-2 py-4 text-xs text-muted-foreground">
            <Loader2 class="size-4 animate-spin" aria-hidden="true" /> {{ t('Загружаем наборы…') }} </div>
          <p v-else-if="!filteredPacks.length" class="py-3 text-xs text-muted-foreground"> {{ t('Наборов статей пока нет.') }} </p>
          <ul v-else class="space-y-2.5">
            <li
              v-for="pack in filteredPacks"
              :key="pack.id"
              class="space-y-2 rounded-lg border border-border p-3"
              :data-test="`kb-pack-item-${pack.id}`"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span class="font-medium text-foreground">{{ pack.title }}</span>
                  <DevTag small tone="neutral">{{ pack.roleKey }}</DevTag>
                </div>
                <div class="flex items-center gap-1.5">
                  <span class="text-xs tabular-nums text-muted-foreground">
                    {{ pack.completedCount }} {{ t('из') }} {{ pack.totalCount }} ({{ pack.percent }}%)
                  </span>
                  <Button
                    v-if="packsCanManage"
                    type="button"
                    size="xs"
                    variant="ghost"
                    @click="startEditPack(pack)"
                  > {{ t('Изменить') }} </Button>
                  <Button
                    v-if="packsCanManage"
                    type="button"
                    size="icon-xs"
                    variant="destructive-soft"
                    :aria-label="t('Удалить набор')"
                    :disabled="busy === `pack-del:${pack.id}`"
                    @click="removePack(pack)"
                  >
                    <Trash2 class="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>
              <Progress :model-value="pack.percent" class="h-1.5" :aria-label="t('Изучено {v0}%', { v0: pack.percent })" />
              <ul v-if="pack.pages.length" class="space-y-1 pt-1 text-xs">
                <li v-for="p in pack.pages" :key="p.id" class="flex items-center justify-between gap-2">
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    class="h-auto min-h-6 min-w-0 justify-start gap-1.5 border-0 p-0 text-left text-xs font-normal [&_svg:not(.v5b-glass-icon)]:size-3.5"
                    @click="navigateToPage(p.id, p.space)"
                  >
                    <CheckCircle2
                      class="size-3.5 shrink-0"
                      :class="p.acknowledgedByMe ? 'text-status-success-fg' : 'text-muted-foreground'"
                      aria-hidden="true"
                    />
                    <span class="truncate">{{ p.title }}</span>
                  </Button>
                  <span class="shrink-0 text-xs text-muted-foreground">
                    {{ p.acknowledgedByMe ? t('прочитано') : t('к чтению') }}
                  </span>
                </li>
              </ul>
            </li>
          </ul>
        </div>

        <DialogFooter>
          <Button type="button" size="sm" variant="outline" @click="packsDialogOpen = false">{{ t('Закрыть') }}</Button>
        </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>

    <!-- Диалог статистики качества статей (#439) -->
    <Dialog v-model:open="statsDialogOpen">
      <DialogContent class="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <div class="space-y-4" data-test="kb-stats-dialog">
          <DialogHeader>
            <DialogTitle>{{ t('Статьи, требующие внимания') }}</DialogTitle>
          </DialogHeader>

        <div v-if="statsLoading" class="flex items-center gap-2 py-4 text-xs text-muted-foreground">
          <Loader2 class="size-4 animate-spin" aria-hidden="true" /> {{ t('Считаем статистику…') }} </div>
        <div v-else-if="stats" class="space-y-3 text-sm">
          <div class="flex flex-wrap gap-2 text-xs">
            <DevTag tone="warning">{{ t('Открыто «Устарело»:') }} {{ stats.totals.openOutdated }}</DevTag>
            <DevTag tone="success">{{ t('Отметок «Помогло»:') }} {{ stats.totals.helpful }}</DevTag>
            <DevTag tone="neutral">{{ t('Всего «Устарело»:') }} {{ stats.totals.outdated }}</DevTag>
          </div>
          <p
            v-if="stats.totalPages != null && stats.totalPages > stats.items.length"
            class="text-xs text-muted-foreground"
            data-test="kb-stats-truncated-note"
          >
            {{ t('Показаны первые {v0} из {v1} статей с оценками (итоги посчитаны по всем).', { v0: stats.items.length, v1: stats.totalPages }) }}
          </p>

          <p v-if="!stats.items.length" class="py-3 text-xs text-muted-foreground"> {{ t('Оценок статей пока нет.') }} </p>
          <ul v-else class="divide-y divide-border/60 rounded-lg border border-border">
            <li
              v-for="row in stats.items"
              :key="row.pageId"
              class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
            >
              <div class="min-w-0 flex-1">
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  class="h-auto min-h-6 max-w-full justify-start border-0 p-0 text-left text-xs font-medium"
                  @click="navigateToPage(row.pageId, row.space)"
                >
                  <span class="truncate">{{ row.title }}</span>
                </Button>
                <p v-if="row.lastOutdatedComment" class="truncate text-xs text-muted-foreground">
                  «{{ row.lastOutdatedComment }}»
                </p>
              </div>
              <div class="flex shrink-0 items-center gap-1.5 tabular-nums">
                <DevTag v-if="row.openOutdatedCount > 0" small tone="warning"> {{ t('Устарело:') }} {{ row.openOutdatedCount }}
                </DevTag>
                <DevTag small :tone="row.helpfulRatio != null && row.helpfulRatio >= 70 ? 'success' : 'neutral'"> {{ t('Помогло:') }} {{ row.helpfulRatio != null ? `${row.helpfulRatio}%` : '—' }} ({{ row.helpfulCount }}/{{ row.totalVotes }})
                </DevTag>
              </div>
            </li>
          </ul>
        </div>

        <DialogFooter>
          <Button type="button" size="sm" variant="outline" @click="statsDialogOpen = false">{{ t('Закрыть') }}</Button>
        </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>
