<script setup lang="ts">
import { mailRulePrompt } from '../mail-rule-prompt';
import ActionHelp from '@/components/ActionHelp.vue';
import { confirmAction } from '@/lib/action-help';
// Правила разбора входящих: список, создание, правка и удаление.
//
// Было: здесь правило можно было только поправить (условие — адрес, домен или
// тема; действие — полка) и удалить, а завести — лишь из письма. ИИ-агент по
// MCP при этом заводил правила с папкой, «прочитано», получателем и List-Id:
// человек видел их как «полка «Переписка»», не мог повторить, а правка молча
// оставляла невидимые действия. Теперь форма умеет то же, что MCP
// (mail-rule-form.ts), и правило заводится прямо здесь.
//
// Удаление и сохранение применяются сразу и не ждут кнопки «Сохранить»
// настроек: правило — не черновик, а действующее указание. Уже разобранные
// письма остаются как были, пока вы сами не выберете применить правило к ним.
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { api, type MailRule } from '../../api';
import { toast } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Loader2, Trash2, Filter, Pencil, Check, X, Plus } from '@/components/icons';
import { CATEGORY_LABELS } from '../mail-filters';
import { useMail } from '../use-mail';
import MailLabels from '../MailLabels.vue';
import {
  emptyRuleForm, ruleActionsText, ruleFormError, ruleFormPayload, ruleMatchLabel, ruleToForm,
  RULE_FOLDER_OPTIONS, RULE_MATCH_OPTIONS, RULE_PATTERN_MAX, RULE_PRIORITY_DEFAULT, RULE_PRIORITY_MAX, type RuleForm,
} from '../mail-rule-form';
import { t } from '@/i18n';

const rules = ref<MailRule[]>([]);
const loading = ref(true);
const error = ref('');
const busyId = ref<number | 'new' | null>(null);
/** Что открыто в форме: id правила, 'new' — новое, null — форма закрыта. */
const editingId = ref<number | 'new' | null>(null);
const form = reactive<RuleForm>(emptyRuleForm());
const mail = useMail();
// Reka UI SelectItem запрещает value="", поэтому «не выбрано» кодируем маркером.
const NONE_VALUE = '__none__';
const ruleFormEl = ref<HTMLElement | null>(null);

function setRuleFormEl(el: unknown): void {
  ruleFormEl.value = el instanceof HTMLElement ? el : null;
}

function scrollRuleFormIntoView(): void {
  void nextTick(() => {
    ruleFormEl.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}

function onMatchTypeChange(v: unknown): void {
  if (typeof v === 'string') form.matchType = v as RuleForm['matchType'];
}
function onMailboxChange(v: unknown): void {
  if (typeof v === 'string') form.mailbox = v;
}
function onShelfChange(v: unknown): void {
  if (typeof v === 'string') form.shelf = v === NONE_VALUE ? '' : v;
}
function onFolderChange(v: unknown): void {
  if (typeof v === 'string') form.folder = v === NONE_VALUE ? '' : (v as RuleForm['folder']);
}

const formError = computed(() => ruleFormError(form));
const patternPlaceholder = computed(() => {
  const raw = RULE_MATCH_OPTIONS.find((o) => o.value === form.matchType)?.placeholder;
  return raw ? t(raw) : '';
});

const labelName = (id: number): string | undefined => mail.labels.value.find((l) => l.id === id)?.name;
const mailboxEmail = (id: number | null | undefined): string | undefined =>
  (id == null ? undefined : mail.mailAccounts.value.find((b) => b.id === id)?.email);

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    rules.value = await api.mail.rules();
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('Не удалось загрузить правила');
  } finally {
    loading.value = false;
  }
}

async function remove(rule: MailRule): Promise<void> {
  if (!(await confirmAction(t('Удалить правило «{v0}»?', { v0: rule.pattern }), {
    effect: t('Новые письма больше не будут разбираться этим правилом.'),
    scope: t('Только выбранное правило. Уже разобранные письма останутся на своих полках и в своих папках.'),
    undo: t('Правило можно создать заново кнопкой «Новое правило».'),
  }))) return;
  busyId.value = rule.id;
  try {
    await api.mail.deleteRule(rule.id);
    rules.value = rules.value.filter((r) => r.id !== rule.id);
    toast.success(t('Правило удалено'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось удалить правило'));
  } finally {
    busyId.value = null;
  }
}

function startCreate(): void {
  Object.assign(form, emptyRuleForm());
  editingId.value = 'new';
  scrollRuleFormIntoView();
}

function startEdit(rule: MailRule): void {
  Object.assign(form, ruleToForm(rule));
  editingId.value = rule.id;
  scrollRuleFormIntoView();
}

/** Сохранить форму: новое правило или правку открытого. Перед сохранением — вопрос о старых письмах. */
async function save(target: number | 'new', source: RuleForm): Promise<void> {
  const problem = ruleFormError(source);
  if (problem) { toast.error(problem); return; }
  const payload = ruleFormPayload(source);
  const actions = ruleActionsText(payload, labelName);
  const ruleMailbox = payload.imapAccountId != null
    ? (mailboxEmail(payload.imapAccountId) ?? t('отключённый'))
    : undefined;
  const application = await mailRulePrompt.ask({
    pattern: payload.pattern,
    target: actions,
    actions,
    movesFolder: payload.folder != null,
    ...(ruleMailbox ? { ruleMailbox } : {}),
    account: payload.imapAccountId ?? mail.activeAccountId.value, folder: mail.activeFolder.value,
    folderLabel: mail.activeFolderLabel.value, accounts: mail.mailAccounts.value,
  });
  if (!application) return;
  const scopedApplication = application.applyToExisting && payload.imapAccountId != null
    ? { ...application, existingAccount: payload.imapAccountId }
    : application;
  busyId.value = target;
  try {
    const result = target === 'new'
      ? await api.mail.createRule({ ...payload, ...scopedApplication })
      : await api.mail.updateRule(target, { ...payload, ...scopedApplication });
    editingId.value = null;
    await Promise.all([load(), mail.loadThreads(), mail.loadFolders(), mail.loadLabels()]);
    toast.success(application.applyToExisting
      ? t('Правило сохранено. Обновлено писем: {v0}', { v0: result.moved })
      : t('Правило сохранено. Оно действует для новых писем'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : t('Не удалось сохранить правило'));
  } finally {
    busyId.value = null;
  }
}

function submitForm(): void {
  if (editingId.value !== null) void save(editingId.value, form);
}

/** «Применить…» — то же правило без правок, с вопросом, к каким письмам. */
function applyNow(rule: MailRule): void {
  void save(rule.id, ruleToForm(rule));
}

onMounted(() => { void load(); void mail.loadLabels(); });
watch(() => mail.labels.value.map((l) => l.id).join(','), () => { void load(); });
</script>

<template>
  <section class="space-y-3">
    <p class="text-xs text-muted-foreground"> {{ t('Правила разбирают новые входящие письма: кладут на полку, перекладывают в «Архив», «Спам» или «Корзину», помечают прочитанными. Условие — отправитель, домен, слово в теме, получатель или рассылка (List-Id). Правила, которые завёл ваш ИИ-агент, показаны здесь же и правятся так же. Старые письма меняются только при вашем выборе: область применения спрашивается перед сохранением.') }} </p>
    <ActionHelp
      :effect="t('Правила и метки сохраняются сразу. Кнопка «Сохранить» внизу относится к остальным настройкам.')"
      :scope="t('При сохранении выберите: только новые письма, текущая папка или весь ящик.')"
      :undo="t('Измените, выключите или удалите правило. Это не вернёт ранее разобранные письма: перенесите их вручную.')"
    />

    <MailLabels />
    <p class="text-xs text-muted-foreground">{{ t('Метки можно создать, переименовать и удалить здесь. Правила и ручная раскладка используют те же метки.') }}</p>

    <div v-if="loading" class="flex items-center gap-2 py-6 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" /> {{ t('Загрузка…') }} </div>

    <p v-else-if="error" class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {{ error }}
    </p>

    <template v-else>
      <div class="flex justify-end">
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="gap-1 text-sm [&_svg:not(.v5b-glass-icon)]:size-3.5"
          :disabled="editingId !== null"
          data-testid="mail-rule-new"
          @click="startCreate"
        >
          <Plus class="size-3.5" /> {{ t('Новое правило') }} </Button>
      </div>

      <div v-if="rules.length === 0 && editingId !== 'new'" class="rounded-md border border-dashed border-border px-3 py-6 text-center text-sm text-muted-foreground">
        <Filter class="mx-auto mb-1.5 size-5 opacity-60" /> {{ t('Правил пока нет') }} </div>

      <ul v-if="rules.length > 0 || editingId === 'new'" class="divide-y divide-border rounded-md border border-border">
        <li
          v-for="r in (editingId === 'new' ? [null, ...rules] : rules)"
          :key="r?.id ?? 'new'"
          class="flex flex-wrap items-center gap-3 px-3 py-2 text-sm"
        >
          <form
            v-if="editingId === (r?.id ?? 'new')"
            :ref="setRuleFormEl"
            class="w-full space-y-3"
            data-testid="mail-rule-form"
            @submit.prevent="submitForm"
          >
            <p class="font-medium">{{ r ? t('Правка правила') : t('Новое правило') }}</p>
            <fieldset class="space-y-2">
              <legend class="text-xs text-muted-foreground">{{ t('Если письмо подходит под условие') }}</legend>
              <div class="grid gap-2 sm:grid-cols-[minmax(0,16rem)_1fr]">
                <Select :model-value="form.matchType" @update:model-value="onMatchTypeChange">
                  <SelectTrigger class="min-w-0" :aria-label="t('Условие правила')">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="o in RULE_MATCH_OPTIONS" :key="o.value" :value="o.value">{{ t(o.label) }}</SelectItem>
                  </SelectContent>
                </Select>
                <input
                  v-model="form.pattern"
                  class="h-9 min-w-0 rounded-lg border border-control bg-surface-card px-3 py-1.5 text-sm outline-none focus-visible:border-focus focus-visible:focus-ring-field"
                  :maxlength="RULE_PATTERN_MAX"
                  :placeholder="patternPlaceholder"
                  :aria-label="t('Значение условия')"
                />
              </div>
              <div class="grid gap-1 text-xs text-muted-foreground">
                <span>{{ t('В каком ящике') }}</span>
                <Select :model-value="form.mailbox" @update:model-value="onMailboxChange">
                  <SelectTrigger class="min-w-0" :aria-label="t('Ящик правила')">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{{ t('Во всех моих ящиках') }}</SelectItem>
                    <SelectItem v-for="box in mail.mailAccounts.value" :key="box.id" :value="String(box.id)">{{ box.email }}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </fieldset>

            <fieldset class="space-y-2">
              <legend class="text-xs text-muted-foreground">{{ t('То сделать (хотя бы одно действие)') }}</legend>
              <div class="grid gap-2 sm:grid-cols-2">
                <div class="grid gap-1 text-xs text-muted-foreground">
                  <span>{{ t('Положить на полку') }}</span>
                  <Select :model-value="form.shelf || NONE_VALUE" @update:model-value="onShelfChange">
                    <SelectTrigger class="min-w-0" :aria-label="t('Полка для писем')">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem :value="NONE_VALUE">{{ t('Не менять полку') }}</SelectItem>
                      <SelectGroup>
                        <SelectLabel>{{ t('Встроенные полки') }}</SelectLabel>
                        <SelectItem v-for="c in CATEGORY_LABELS" :key="c.value" :value="`category:${c.value}`">{{ t(c.label) }}</SelectItem>
                      </SelectGroup>
                      <SelectGroup v-if="mail.labels.value.length">
                        <SelectLabel>{{ t('Метки') }}</SelectLabel>
                        <SelectItem v-for="l in mail.labels.value" :key="l.id" :value="`label:${l.id}`">{{ l.name }}</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
                <div class="grid gap-1 text-xs text-muted-foreground">
                  <span>{{ t('Переложить в папку') }}</span>
                  <Select :model-value="form.folder || NONE_VALUE" @update:model-value="onFolderChange">
                    <SelectTrigger class="min-w-0" :aria-label="t('Папка для писем')">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem :value="NONE_VALUE">{{ t('Не перекладывать') }}</SelectItem>
                      <SelectItem v-for="f in RULE_FOLDER_OPTIONS" :key="f.value" :value="f.value">{{ t(f.label) }}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <label class="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox :model-value="form.markRead" :aria-label="t('Пометить прочитанным')" @update:model-value="form.markRead = $event === true" />
                <span>{{ t('Пометить прочитанным') }}</span>
              </label>
            </fieldset>

            <fieldset class="space-y-2">
              <legend class="text-xs text-muted-foreground">{{ t('Порядок и работа правила') }}</legend>
              <label class="flex flex-wrap items-center gap-2"> {{ t('Порядок') }} <input
                  v-model.number="form.priority"
                  type="number" min="0" :max="RULE_PRIORITY_MAX" step="1"
                  class="h-9 w-24 rounded-lg border border-control bg-surface-card px-2.5 py-1.5 text-sm outline-none focus-visible:border-focus focus-visible:focus-ring-field"
                  :aria-label="t('Порядок правила')"
                />
                <span class="text-xs text-muted-foreground">{{ t('меньше — раньше; обычное правило —') }} {{ RULE_PRIORITY_DEFAULT }}</span>
              </label>
              <label class="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox :model-value="form.stopProcessing" :aria-label="t('Не проверять следующие правила')" @update:model-value="form.stopProcessing = $event === true" />
                <span>{{ t('После этого правила следующие не проверять') }}</span>
              </label>
              <label class="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox :model-value="form.enabled" :aria-label="t('Правило включено')" @update:model-value="form.enabled = $event === true" />
                <span>{{ t('Правило включено') }}</span>
              </label>
            </fieldset>

            <p v-if="formError && form.pattern.trim()" class="text-xs text-destructive" role="alert">{{ formError }}</p>
            <div class="flex justify-end gap-2">
              <Button type="button" variant="outline" size="sm" class="gap-1 [&_svg:not(.v5b-glass-icon)]:size-3.5" @click="editingId = null"><X class="size-3.5" /> {{ t('Отмена') }}</Button>
              <Button
                type="submit"
                size="sm"
                class="gap-1 [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :disabled="busyId !== null || formError !== null"
              >
                <Check class="size-3.5" /> {{ t('Сохранить правило') }} </Button>
            </div>
          </form>

          <template v-else-if="r">
            <div class="min-w-0 flex-1" :class="{ 'opacity-60': !r.enabled }">
              <div class="break-all font-medium">{{ r.pattern }}</div>
              <div class="text-xs text-muted-foreground">
                {{ ruleMatchLabel(r.matchType) }} → {{ ruleActionsText(r, labelName) }}
              </div>
              <div class="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                <span v-if="!r.enabled">{{ t('выключено') }}</span>
                <span v-if="r.imapAccountId != null">{{ t('только ящик') }} {{ mailboxEmail(r.imapAccountId) ?? t('отключённый') }}</span>
                <span v-if="r.priority !== RULE_PRIORITY_DEFAULT">{{ t('порядок') }} {{ r.priority }}</span>
                <span v-if="r.stopProcessing">{{ t('дальше правила не проверяются') }}</span>
              </div>
            </div>
            <Button type="button" variant="outline" size="xs" :disabled="busyId !== null || editingId !== null" @click="applyNow(r)">{{ t('Применить…') }}</Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              class="shrink-0 text-muted-foreground hover:text-foreground"
              :disabled="editingId !== null"
              :title="t('Изменить правило для {v0}', { v0: r.pattern })"
              :aria-label="t('Изменить правило для {v0}', { v0: r.pattern })"
              @click="startEdit(r)"
            >
              <Pencil class="size-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              class="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              :disabled="busyId === r.id"
              :title="t('Удалить правило для {v0}', { v0: r.pattern })"
              :aria-label="t('Удалить правило для {v0}', { v0: r.pattern })"
              @click="remove(r)"
            >
              <Loader2 v-if="busyId === r.id" class="size-4 animate-spin" />
              <Trash2 v-else class="size-4" />
            </Button>
          </template>
        </li>
      </ul>
    </template>
  </section>
</template>
