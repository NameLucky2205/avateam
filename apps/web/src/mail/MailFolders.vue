<script setup lang="ts">
import { confirmAction } from '@/lib/action-help';
// Панель папок почты. Самодостаточна: всё состояние и действия берёт из
// singleton-стора useMail(). Рендерится в ЛЕВОМ САЙДБАРЕ приложения (App.vue)
// как `<MailFolders />` без props. Ширину задаёт родитель — внутри w-full.
// Внизу — кнопка «Настройки», открывающая локальный MailSettingsDialog.
import { computed, defineAsyncComponent, ref } from 'vue';
import { useMail } from './use-mail';
import { folderMeta } from './mail-types';
import { Button } from '@/components/ui/button';
import { Pencil, LogIn, ChevronDown, Filter, Plus, SlidersHorizontal, Trash2, X, GlassIcon, type GlassIconName } from '@/components/icons';
import { t } from '@/i18n';

const FOLDER_GLASS: Readonly<Record<string, GlassIconName>> = {
  inbox: 'inbox',
  outbox: 'send',
  sent: 'send',
  drafts: 'docs',
  starred: 'star',
  archive: 'archive',
  spam: 'bug',
  trash: 'trash',
};
function folderGlass(key: string): GlassIconName {
  return FOLDER_GLASS[key] ?? 'mail';
}
import { toast } from '@/components/ui/sonner';
import MailLabels from './MailLabels.vue';
import { describeConditions, SHELF_LABELS } from './mail-filters';
import type { MailFilterConditions, SavedMailFilter } from '../api';
import MailboxMirrorFolders from './MailboxMirrorFolders.vue';
import { useMailboxMirrors } from './mailbox-mirrors';

const emit = defineEmits<{ select: [] }>();
const mirrors = useMailboxMirrors();

// Диалоги настроек и фильтра (с редактором подписи и правилами — ~90 КБ) нужны
// по щелчку, а панель папок входит в оболочку приложения: статический импорт
// тащил их во входной кусок (аудит 22.10.2026).
const MailSettingsDialog = defineAsyncComponent(() => import('./MailSettingsDialog.vue'));
const MailFilterDialog = defineAsyncComponent(() => import('./MailFilterDialog.vue'));

const mail = useMail();
const {
  folders, activeFolder, activeLabel, activeLabelName, mailAccounts, activeAccountId,
  accountStats, savedFilters, activeFilterId, filtersError,
} = mail;

// Переключатель подключённых ящиков: когда их несколько, письма иначе идут
// вперемешку и не видно, на какой адрес пришло письмо.
const accountsOpen = ref(false);

/** Непрочитанные по конкретному ящику (для цифры рядом с адресом). */
function unreadOf(id: number): number {
  return accountStats.value?.boxes.find((s) => s.id === id)?.unread ?? 0;
}

// Письма без привязки к ящику (внутренние, историческое наполнение) — отдельный
// пункт: без него они были бы видны только в режиме «Все ящики» и выглядели бы
// как чужие. Показываем, только когда такие письма есть.
const unassigned = computed(() => accountStats.value?.unassigned ?? null);

// Переключатель нужен, только когда есть между чем выбирать: при нуле ящиков
// «Все ящики» и «Без ящика» дают одно и то же.
const showSwitcher = computed<boolean>(
  () => mailAccounts.value.length > 1 || (mailAccounts.value.length === 1 && unassigned.value != null)
);

/*
 * Чей ящик открыт — написано всегда.
 *
 * Переключатель появлялся, только когда было между чем переключаться: человек
 * без подключённой внешней почты видел список писем и не понимал, чьи они и
 * откуда взялись. Теперь адрес свой виден сразу, а если внешняя почта не
 * подключена — сказано и это. Жучок №46.
 */
const myAddress = computed<string>(() => accountStats.value?.mailbox?.email ?? '');
const nothingConnected = computed<boolean>(() => mailAccounts.value.length === 0);

/*
 * Подключён ровно один ящик и писем вне его нет — значит, открыт он: из него
 * эти письма и с него уйдёт ответ. Раньше здесь стоял внутренний адрес
 * (логин@avateam.ru), а окно письма писало «От: …@example.com» — человек видел
 * два разных «своих» ящика и считал, что выбран не тот (жучок №114).
 */
const shownAddress = computed<string>(() =>
  mailAccounts.value.length === 1 ? (mailAccounts.value[0]?.email ?? myAddress.value) : myAddress.value);

// Общий счётчик приходит с сервера отдельно: сумма по ящикам завышала бы его —
// письмо, доставленное на два адреса, попадает сразу в обе строки.
const totalUnread = computed<number>(() => accountStats.value?.all.unread ?? 0);

const activeAccountLabel = computed<string>(() => {
  const id = activeAccountId.value;
  if (id === 'unassigned') return t('Без ящика');
  if (id == null) return t('Все ящики');
  return mailAccounts.value.find((a) => a.id === id)?.email ?? t('Все ящики');
});

// Локальное состояние диалога настроек почты.
const settingsOpen = ref(false);

// ---- сохранённые фильтры ----
// У каждого фильтра свой набор условий; правятся они в MailFilterDialog.
// Отбор выполняет сервер, поэтому фильтр ищет по всей папке, а не по видимому
// куску списка.
const filterDialogOpen = ref(false);
const editingFilter = ref<SavedMailFilter | null>(null);
const savingFilter = ref(false);

function accountLabel(a: MailFilterConditions['account']): string {
  if (a === 'unassigned') return t('без ящика');
  return mailAccounts.value.find((m) => m.id === a)?.email ?? t('выбранный ящик');
}

function summaryOf(f: SavedMailFilter): string {
  return describeConditions(f.conditions, (k) => folderMeta(k).label, accountLabel);
}

function openNewFilter(): void {
  mirrors.close();
  editingFilter.value = null;
  filterDialogOpen.value = true;
}

function openFilterSettings(f: SavedMailFilter): void {
  mirrors.close();
  editingFilter.value = f;
  filterDialogOpen.value = true;
}

async function onFilterSave(
  payload: { id: number | null; name: string; conditions: MailFilterConditions },
): Promise<void> {
  if (savingFilter.value) return;
  savingFilter.value = true;
  try {
    await mail.saveFilter(payload);
    filterDialogOpen.value = false;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить фильтр'));
  } finally {
    savingFilter.value = false;
  }
}

async function dropFilter(f: SavedMailFilter): Promise<void> {
  mirrors.close();
  if (!(await confirmAction(t('Удалить фильтр «{v0}»?', { v0: f.name }), {'effect': t('Сохранённый фильтр исчезнет из списка.'), 'scope': t('Только фильтр; письма не удаляются.'), 'undo': t('Создайте фильтр заново с нужными условиями.')}))) return;
  try {
    await mail.removeFilter(f.id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить фильтр'));
  }
}
</script>

<template>
  <div class="flex w-full flex-col gap-2">
    <MailboxMirrorFolders @select="emit('select')" />
    <Button class="w-full justify-start" @click="mirrors.close(); mail.startCompose('new'); emit('select')">
      <Pencil class="size-4" /> {{ t('Написать') }} </Button>

    <!-- выбор ящика: виден, когда есть что выбирать (>1 ящика или письма без ящика) -->
    <div v-if="showSwitcher" class="border-t border-border/70 pt-1.5">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        class="h-auto min-h-7 w-full justify-start gap-2 px-2 py-1 text-left text-sm font-normal"
        :aria-expanded="accountsOpen"
        @click="mirrors.close(); accountsOpen = !accountsOpen"
      >
        <GlassIcon name="mail" :size="18" />
        <span class="min-w-0 flex-1 truncate font-medium">{{ activeAccountLabel }}</span>
        <ChevronDown class="size-4 shrink-0 text-muted-foreground transition-transform" :class="accountsOpen ? 'rotate-180' : ''" />
      </Button>

      <div v-if="accountsOpen" class="mt-0.5 space-y-0.5 pt-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          :selected="activeAccountId === null"
          class="h-auto w-full justify-start gap-2 px-2 py-1.5 text-left text-sm"
          :class="activeAccountId === null ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
          @click="mirrors.close(); mail.selectAccount(null); accountsOpen = false; emit('select')"
        >
          <span class="min-w-0 flex-1 truncate">{{ t('Все ящики') }}</span>
          <span v-if="totalUnread > 0" class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ totalUnread }}</span>
        </Button>
        <Button
          v-for="a in mailAccounts"
          :key="a.id"
          type="button"
          variant="ghost"
          size="sm"
          :selected="activeAccountId === a.id"
          class="h-auto w-full justify-start gap-2 px-2 py-1.5 text-left text-sm [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :class="activeAccountId === a.id ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
          @click="mirrors.close(); mail.selectAccount(a.id); accountsOpen = false; emit('select')"
        >
          <LogIn v-if="a.authType === 'oauth'" class="size-3.5 shrink-0" />
          <span class="min-w-0 flex-1 truncate">{{ a.email }}</span>
          <span v-if="unreadOf(a.id) > 0" class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ unreadOf(a.id) }}</span>
        </Button>

        <!-- письма, не относящиеся ни к одному подключённому ящику -->
        <div v-if="unassigned" class="border-t border-border/70 pt-0.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            :selected="activeAccountId === 'unassigned'"
            class="h-auto w-full justify-start gap-2 px-2 py-1.5 text-left text-sm"
            :class="activeAccountId === 'unassigned' ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
            :title="t('Внутренние письма и письма, полученные до подключения ящиков — всего {v0}', { v0: unassigned.total })"
            @click="mirrors.close(); mail.selectAccount('unassigned'); accountsOpen = false; emit('select')"
          >
            <span class="min-w-0 flex-1 truncate">{{ t('Без ящика') }}</span>
            <span v-if="unassigned.unread > 0" class="shrink-0 text-xs tabular-nums text-muted-foreground">{{ unassigned.unread }}</span>
          </Button>
        </div>
      </div>
    </div>

    <!-- Чей ящик открыт — когда переключать нечего: единственный подключённый
         ящик, а без подключённых — внутренний адрес. -->
    <div
      v-if="!showSwitcher && shownAddress"
      class="rounded-lg bg-muted/50 px-2.5 py-1.5 text-xs"
    >
      <div class="flex items-center gap-2">
        <GlassIcon name="mail" :size="18" />
        <span
          class="min-w-0 flex-1 truncate font-medium text-foreground"
          :title="shownAddress !== myAddress && myAddress ? t('Внутренний адрес в системе: {v0}', { v0: myAddress }) : undefined"
        >{{ shownAddress }}</span>
      </div>
      <p v-if="nothingConnected" class="mt-1 leading-snug text-muted-foreground"> {{ t('Это внутренний ящик: письма внутри системы. Внешняя почта не подключена — подключить можно в настройках почты.') }} </p>
    </div>

    <nav class="flex flex-col gap-0.5 pt-0.5" :aria-label="t('Папки почты')">
      <Button
        v-for="f in folders"
        :key="f.key"
        type="button"
        variant="ghost"
        size="sm"
        :selected="activeFolder === f.key && activeLabel === null"
        class="h-auto min-h-7 w-full justify-start gap-2.5 px-2.5 py-1 text-left text-sm"
        :class="activeFolder === f.key && activeLabel === null ? 'font-medium' : 'font-normal text-foreground'"
        :aria-current="activeFolder === f.key && activeLabel === null ? 'page' : undefined"
        @click="mirrors.close(); mail.selectFolder(f.key); emit('select')"
      >
        <GlassIcon :name="folderGlass(f.key)" :size="18" />
        <span class="min-w-0 flex-1 truncate" :title="folderMeta(f.key).label">{{ folderMeta(f.key).label }}</span>
        <!-- Цифры значат одно и то же во всех папках: синий кружок — непрочитанные,
             серое число — сколько писем в папке. Раньше у одних папок стояли
             непрочитанные, у других — всего, и «Архив 2» при 492 письмах читался
             как «архив почти пуст». -->
        <span
          v-if="f.unread > 0"
          class="grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-xs font-semibold tabular-nums"
          :class="activeFolder === f.key ? 'bg-primary text-primary-foreground' : 'bg-primary/15 text-primary'"
          :title="t('Непрочитанных: {v0}', { v0: f.unread })"
        >
          {{ f.unread }}
        </span>
        <span
          v-if="f.total > 0"
          class="text-xs tabular-nums text-muted-foreground"
          :title="t('Всего писем: {v0}', { v0: f.total })"
        >
          {{ f.total }}
        </span>
      </Button>
    </nav>

    <!-- метки/ярлыки -->
    <!-- встроенные полки: клиенты всегда первыми, затем обычная переписка и прочее -->
    <div class="border-t border-border/70 pt-1.5">
      <div class="flex items-center gap-2 px-2 pb-0.5">
        <GlassIcon name="inbox" :size="16" />
        <span class="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">{{ t('Полки') }}</span>
      </div>
      <div class="space-y-0.5">
        <Button
          v-for="c in SHELF_LABELS"
          :key="c.value"
          type="button"
          variant="ghost"
          size="sm"
          :selected="mail.activeCategory.value === c.value"
          :aria-pressed="mail.activeCategory.value === c.value"
          :title="c.value === 'clients'
            ? t('Письма во «Входящих» от контактов и контрагентов из справочника')
            : t('{v0} во «Входящих»', { v0: t(c.label) })"
          class="h-auto min-h-7 w-full justify-start gap-2 px-2.5 py-1 text-left text-sm"
          :class="mail.activeCategory.value === c.value ? 'font-medium' : 'font-normal text-muted-foreground hover:text-foreground'"
          @click="mirrors.close(); mail.selectCategory(mail.activeCategory.value === c.value ? null : c.value); emit('select')"
        >
          <span class="min-w-0 flex-1 truncate">{{ t(c.label) }}</span>
          <span
            v-if="(mail.categoryUnread.value[c.value] ?? 0) > 0"
            class="shrink-0 rounded-full bg-primary/15 px-1.5 text-xs font-medium tabular-nums text-primary"
          >{{ mail.categoryUnread.value[c.value] }}</span>
        </Button>
      </div>
    </div>

    <MailLabels @select="mirrors.close(); emit('select')" />

    <!-- фильтры: у каждого свой набор условий, правится в диалоге настроек -->
    <div class="border-t border-border/70 pt-1.5">
      <div class="flex items-center gap-2 px-2 pb-0.5">
        <Filter class="size-3.5 shrink-0 text-muted-foreground" />
        <span class="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">{{ t('Фильтры') }}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          class="size-6 shrink-0 text-muted-foreground hover:text-foreground"
          :title="t('Новый фильтр')"
          :aria-label="t('Новый фильтр')"
          @click="openNewFilter"
        >
          <Plus class="size-4" />
        </Button>
      </div>

      <div v-if="savedFilters.length" class="space-y-0.5">
        <div
          v-for="f in savedFilters"
          :key="f.id"
          class="group flex items-center gap-0.5 rounded-lg"
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            :selected="activeFilterId === f.id"
            class="h-auto min-w-0 flex-1 flex-col items-stretch justify-start gap-0 px-2 py-1.5 text-left font-normal"
            :class="activeFilterId === f.id ? '' : 'text-muted-foreground hover:text-foreground'"
            :title="summaryOf(f)"
            @click="mirrors.close(); mail.applyFilter(f.id); emit('select')"
          >
            <span class="block truncate text-sm" :class="activeFilterId === f.id ? 'font-medium' : ''">{{ f.name }}</span>
            <span class="block truncate text-xs text-muted-foreground">{{ summaryOf(f) }}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="size-6 shrink-0 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :title="t('Настройки фильтра')"
            :aria-label="t('Настройки фильтра')"
            @click.stop="openFilterSettings(f)"
          >
            <SlidersHorizontal class="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="size-6 shrink-0 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100 [&_svg:not(.v5b-glass-icon)]:size-3.5"
            :title="t('Удалить фильтр')"
            :aria-label="t('Удалить фильтр')"
            @click.stop="dropFilter(f)"
          >
            <Trash2 class="size-3.5" />
          </Button>
        </div>

        <Button
          v-if="activeFilterId !== null"
          type="button"
          variant="ghost"
          size="xs"
          class="w-full justify-start gap-1.5 px-2 font-normal text-muted-foreground hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
          @click="mirrors.close(); mail.clearFilter(); emit('select')"
        >
          <X class="size-3.5" /> {{ t('Показать всю папку') }} </Button>
      </div>

      <!-- Сбой загрузки нельзя показывать как «фильтров нет»: человек решит,
           что они пропали, и начнёт заводить их заново. -->
      <p v-else-if="filtersError" role="alert" class="px-2 pb-0.5 text-xs leading-snug text-destructive">
        {{ filtersError }}
      </p>
      <p v-else class="px-2 pb-0.5 text-xs leading-snug text-muted-foreground"> {{ t('Фильтр отбирает письма по своим условиям: отправитель, тема, период, вложения.') }} </p>
    </div>

    <MailFilterDialog
      v-model:open="filterDialogOpen"
      :filter="editingFilter"
      :saving="savingFilter"
      @save="onFilterSave"
    />

    <!-- настройки почты -->
    <div class="border-t border-border/70 pt-1.5">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        class="h-auto min-h-7 w-full justify-start gap-2.5 px-2.5 py-1 text-left text-sm font-normal text-muted-foreground hover:text-foreground"
        @click="mirrors.close(); settingsOpen = true"
      >
        <GlassIcon name="settings" :size="18" />
        <span class="min-w-0 flex-1 truncate">{{ t('Настройки почты') }}</span>
      </Button>
    </div>

    <MailSettingsDialog v-model:open="settingsOpen" />
  </div>
</template>
