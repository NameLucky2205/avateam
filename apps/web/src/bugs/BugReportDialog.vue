<script setup lang="ts">
// Окно багрепорта. Скриншот уже сделан родителем (App.vue) ДО открытия окна —
// иначе окно попало бы в кадр. Здесь превью, описание ситуации и отправка:
// вместе с текстом уходит автодиагностика (сборка, вьюпорт, слои, хвост
// ошибок консоли) — без кук и токенов.
//
// «Мои репорты» показывает переписку, «Внешние стенды» управляет токенами.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { ImageMarkupDialog, useImageMarkup } from '../records/use-image-markup';
import { api, type BugCaptureTokenItem, type BugReport } from '../api';
import {
  MAX_RECORDING_SECONDS,
  startScreenRecording,
  type BugDiagnostics,
  type ScreenRecordingSession,
} from './bug-capture';
import { sanitizeBugDiagnostics } from '@avateam/shared';
import { currentUser, sectionOpen } from '../auth';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Banner } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/sonner';
import { confirmAction } from '@/lib/action-help';
import { Check, Copy, ImageOff, Loader2, Paperclip, Plus, Square, Trash2, Video, X, GlassIcon } from '@/components/icons';
import { isImage, pickPastedFiles } from '../dev/paste-files';
import BugFiles from './BugFiles.vue';
import BugThread from './BugThread.vue';
import { t as tr, intlLocale } from '@/i18n';

const props = defineProps<{
  screenshot: string | null;
  diagnostics: BugDiagnostics;
  initialTab?: 'new' | 'mine' | 'external';
}>();

const open = defineModel<boolean>('open', { required: true });

/*
 * Потолки — те же, что на сервере (BUG_FILE_MAX_BYTES и BUG_FILES_PER_REPORT
 * в apps/api/src/bugs/files.ts). Проверяем до отправки: узнать о лимите после
 * загрузки большого файла — худший способ о нём узнать.
 */
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_FILE_MB = Math.round(MAX_FILE_BYTES / 1024 / 1024);
const MAX_FILES = 10;

function resolveInitialTab(): 'new' | 'mine' | 'external' {
  const requested = props.initialTab ?? 'new';
  if (requested === 'external' && !currentUser.value?.isStaff) return 'new';
  return requested;
}

const tab = ref<'new' | 'mine' | 'external'>(resolveInitialTab());
const tabOptions = computed<SegmentedOption<'new' | 'mine' | 'external'>[]>(() => [
  { value: 'new', label: tr('Новый репорт') },
  { value: 'mine', label: tr('Мои репорты') },
  ...(currentUser.value?.isStaff ? [{ value: 'external' as const, label: tr('Внешние стенды'), testId: 'bug-external-tab' }] : []),
]);
const description = ref('');
const sending = ref(false);
const sendToIntake = ref(false);
const steps = ref('');
const expected = ref('');
const dueAt = ref('');
const attachScreenshot = ref(true);
const recordingActive = ref(false);
const recordingStarting = ref(false);
const recordingSec = ref(0);
const recordedVideo = ref<{ file: File; url: string; durationSec: number } | null>(null);
let recorderSession: ScreenRecordingSession | null = null;
const taskEnabled = computed(() => sendToIntake.value && currentUser.value?.isStaff === true && sectionOpen('dev'));
const { markup, finishMarkup, prepareFile } = useImageMarkup();
const editedScreenshot = ref<string | null>(null);
const screenshotPreview = computed(() => attachScreenshot.value ? (editedScreenshot.value ?? props.screenshot) : null);
const preparingScreenshot = ref(false);
const screenshotFailed = ref(false);
const submitBlocked = computed(() => sending.value || recordingActive.value || recordingStarting.value || !!markup.value || preparingScreenshot.value
  || (attachScreenshot.value && screenshotFailed.value));
let captureGeneration = 0;

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function clearRecordedVideo(): void {
  if (recordedVideo.value?.url) URL.revokeObjectURL(recordedVideo.value.url);
  recordedVideo.value = null;
  recordingSec.value = 0;
}

function cancelRecording(): void {
  if (recorderSession) {
    recorderSession.cancel();
    recorderSession = null;
  }
  recordingActive.value = false;
}

async function toggleScreenRecording(): Promise<void> {
  if (recordingStarting.value) return;
  if (recordingActive.value) {
    const session = recorderSession;
    recorderSession = null;
    recordingActive.value = false;
    const res = session ? await session.stop() : null;
    if (res) {
      clearRecordedVideo();
      recordedVideo.value = { file: res.file, url: URL.createObjectURL(res.file), durationSec: res.durationSec };
      toast.success(tr('Запись сохранена ({v0})', { v0: formatTimer(res.durationSec) }));
    }
    return;
  }
  if (!recordedVideo.value && pending.value.length >= MAX_FILES) {
    toast.error(tr('К репорту уже приложено {v0} файлов — уберите один, чтобы записать экран', { v0: MAX_FILES }));
    return;
  }
  const generation = captureGeneration;
  recordingStarting.value = true;
  try {
    const session = await startScreenRecording({
      maxSeconds: MAX_RECORDING_SECONDS,
      onTick: (sec) => {
        if (generation !== captureGeneration) return;
        recordingSec.value = sec;
      },
      onEnded: (res) => {
        if (generation !== captureGeneration) return;
        recorderSession = null;
        recordingActive.value = false;
        if (res) {
          clearRecordedVideo();
          recordedVideo.value = { file: res.file, url: URL.createObjectURL(res.file), durationSec: res.durationSec };
          toast.success(tr('Запись экрана завершена ({v0})', { v0: formatTimer(res.durationSec) }));
        }
      },
    });
    if (generation !== captureGeneration || !open.value) {
      session.cancel();
      return;
    }
    recorderSession = session;
    recordingActive.value = true;
  } catch (e) {
    if (generation !== captureGeneration) return;
    recordingActive.value = false;
    recorderSession = null;
    toast.error(e instanceof Error ? e.message : tr('Не удалось начать запись экрана'));
  } finally {
    if (generation === captureGeneration) recordingStarting.value = false;
  }
}

// Снимок хранится в памяти окна. Ни исходные пиксели, ни промежуточные
// редакции не загружаются до явного подтверждения итогового кадра.
async function reviewScreenshot(): Promise<boolean> {
  const data = screenshotPreview.value;
  if (!data || markup.value || preparingScreenshot.value || !open.value) return false;
  const generation = captureGeneration;
  // Закрытие редактора ещё не означает, что новый кадр готов к отправке.
  preparingScreenshot.value = true;
  try {
    const match = /^data:image\/(jpeg|png);base64,/i.exec(data);
    if (!match) throw new Error();
    const bytes = Uint8Array.from(atob(data.slice(match[0].length)), c => c.charCodeAt(0));
    const input = new File([bytes], tr('снимок.jpg'), { type: 'image/' + match[1] });
    const output = await prepareFile(input, 'report');
    if (!output || generation !== captureGeneration || !attachScreenshot.value) return false;
    const result = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => typeof reader.result === 'string' && reader.result ? resolve(reader.result) : reject();
      reader.onerror = reader.onabort = reject;
      reader.readAsDataURL(output);
    });
    if (generation !== captureGeneration || !attachScreenshot.value) return false;
    if (result.length > 4_000_000) {
      screenshotFailed.value = true;
      toast.error(tr('Снимок слишком большой. Отключите его или добавьте отдельным файлом.'));
      return false;
    }
    editedScreenshot.value = result;
    screenshotFailed.value = false;
    return true;
  } catch {
    if (generation !== captureGeneration) return false;
    screenshotFailed.value = true;
    toast.error(tr('Не удалось подготовить снимок. Он не отправлен.'));
    return false;
  } finally {
    if (generation === captureGeneration) preparingScreenshot.value = false;
  }
}


/*
 * Файлы, приложенные до отправки.
 *
 * Репорта ещё нет, цеплять не к чему: держим рядом с формой и отправляем сразу
 * после создания — как в быстрой карточке доски. Превью на objectURL, его
 * положено отзывать, иначе вкладка держит снимки до перезагрузки.
 */
interface Pending {
  key: number;
  file: File;
  name: string;
  preview: string | null;
}

const pending = ref<Pending[]>([]);
const totalAttachedCount = computed(() => pending.value.length + (recordedVideo.value ? 1 : 0));
let nextKey = 0;

async function take(files: readonly File[]): Promise<void> {
  if (markup.value || sending.value || !open.value) return;
  const generation = captureGeneration;
  const { accepted, tooBig } = pickPastedFiles([...files], MAX_FILE_BYTES);
  for (const name of tooBig) toast.error(tr('«{v0}» больше {v1} МБ — такой файл сервер не примет', { v0: name, v1: MAX_FILE_MB }));
  if (accepted.length === 0) return;

  // Больше десяти вложений (включая запись экрана) репорт не держит: скажем об этом сразу.
  const free = Math.max(0, MAX_FILES - totalAttachedCount.value);
  if (free === 0) {
    toast.error(tr('Больше {v0} файлов к репорту приложить нельзя', { v0: MAX_FILES }));
    return;
  }
  const batch = accepted.slice(0, free);
  if (batch.length < accepted.length) {
    toast.warning(tr('Возьмём {v0} из {v1}: предел — {v2} файлов', { v0: batch.length, v1: accepted.length, v2: MAX_FILES }));
  }

  for (const item of batch) {
    const file = await prepareFile(item.file);
    if (generation !== captureGeneration || !open.value || sending.value) return;
    if (!file) continue;
    if (file.size > MAX_FILE_BYTES) { toast.error(tr('Обработанный снимок больше 25 МБ. Уменьшите его.')); continue; }
    if (totalAttachedCount.value >= MAX_FILES) return;
    pending.value.push({ key: nextKey++, file, name: file.name, preview: isImage(file) ? URL.createObjectURL(file) : null });
  }
}

function dropPending(key: number): void {
  const gone = pending.value.find((p) => p.key === key);
  if (gone?.preview) URL.revokeObjectURL(gone.preview);
  pending.value = pending.value.filter((p) => p.key !== key);
}

function clearPending(): void {
  for (const p of pending.value) if (p.preview) URL.revokeObjectURL(p.preview);
  pending.value = [];
}

const dragOver = ref(false);

function onPaste(e: ClipboardEvent): void {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length === 0) return; // обычный текст пусть вставляется как вставлялся
  e.preventDefault();
  take(files);
}

function onDrop(e: DragEvent): void {
  dragOver.value = false;
  const files = [...(e.dataTransfer?.files ?? [])];
  if (files.length > 0) take(files);
}

function pickFiles(): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.onchange = () => take([...(input.files ?? [])]);
  input.click();
}

async function submit(): Promise<void> {
  if (submitBlocked.value) return;
  if (!description.value.trim()) {
    toast.error(tr('Опишите, что пошло не так — без этого баг не воспроизвести'));
    return;
  }
  if (taskEnabled.value && (!steps.value.trim() || !expected.value.trim() || !dueAt.value)) {
    toast.error(tr('Для задачи укажите шаги, ожидаемый результат и срок'));
    return;
  }
  sending.value = true;
  try {
    if (screenshotPreview.value && !editedScreenshot.value && !(await reviewScreenshot())) return;
    // Захватываем файлы до await: если окно закроют во время отправки, запись и вложения всё равно доедут.
    const videoFile = recordedVideo.value?.file ?? null;
    const videoDurationSec = recordedVideo.value?.durationSec;
    const pendingFiles = pending.value.map((p) => ({ file: p.file, name: p.name }));
    const { id, taskId } = await api.createBugReport({
      description: description.value.trim(),
      diagnostics: sanitizeBugDiagnostics({
        ...props.diagnostics,
        ...(videoDurationSec != null ? { recordingDurationSec: videoDurationSec } : {}),
      }),
      screenshot: attachScreenshot.value ? editedScreenshot.value ?? undefined : undefined,
      ...(taskEnabled.value ? { intake: {
        steps: steps.value.trim(), expected: expected.value.trim(), dueAt: dueAt.value,
      } } : {}),
    });

    /*
     * Репорт уже создан, поэтому упавшую загрузку не выдаём за отмену: говорим,
     * что именно не доехало. Такой файл всегда можно приложить потом — в «Моих
     * репортах» вложения добавляются и после отправки.
     */
    const failed: string[] = [];
    if (videoFile) {
      try {
        await api.uploadBugReportFile(id, videoFile);
      } catch {
        failed.push(videoFile.name);
      }
    }
    for (const p of pendingFiles) {
      try {
        await api.uploadBugReportFile(id, p.file);
      } catch {
        failed.push(p.name);
      }
    }
    if (failed.length > 0) {
      toast.error(tr('Репорт отправлен, но не приложилось: {v0}', { v0: failed.join(', ') }), {
        description: tr('Откройте «Мои репорты» и приложите файл ещё раз.'),
      });
    } else {
      toast.success(taskId ? tr('Создана задача AVA-{v0} в «Разборе»', { v0: taskId }) : tr('Репорт отправлен'), {
        description: tr('Ответственный получил уведомление. Ответы по репорту придут сюда же, в «Мои репорты».'),
      });
    }

    description.value = '';
    attachScreenshot.value = true;
    sendToIntake.value = false;
    steps.value = expected.value = dueAt.value = '';
    clearRecordedVideo();
    clearPending();
    open.value = false;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось отправить репорт'));
  } finally {
    sending.value = false;
  }
}

// ─── Мои репорты ──────────────────────────────────────────────────────────────

const mine = ref<BugReport[]>([]);
const mineLoading = ref(false);
const openedId = ref<number | null>(null);

const opened = computed<BugReport | null>(
  () => mine.value.find((r) => r.id === openedId.value) ?? null
);

async function loadMine(): Promise<void> {
  mineLoading.value = true;
  try {
    mine.value = await api.myBugReports();
    // Открываем последний: чаще всего человек пришёл сюда за ответом по нему.
    if (openedId.value == null) openedId.value = mine.value[0]?.id ?? null;
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось загрузить ваши репорты'));
  } finally {
    mineLoading.value = false;
  }
}

// ─── Внешние стенды и браузерное расширение (#349, #465) ──────────────────────
const captureTokens = ref<BugCaptureTokenItem[]>([]);
const tokensLoading = ref(false);
const tokenName = ref('');
const tokenOriginsText = ref('');
const tokenCreating = ref(false);
const revokingId = ref<number | null>(null);
const standAccount = ref<boolean | null>(null);
const tokenOrigins = computed(() => tokenOriginsText.value.split(/[\s,]+/).filter(Boolean));
const canCreateToken = computed(() => standAccount.value !== null && !tokenCreating.value
  && !!tokenName.value.trim() && tokenOrigins.value.length > 0);
const createdTokenPlain = ref('');
const createdTokenId = ref<number | null>(null);
const tokenCopied = ref(false);
let tokenGeneration = 0;

function clearTokenSecret(): void {
  createdTokenPlain.value = '';
  createdTokenId.value = null;
  tokenCopied.value = false;
}

function tokenStatus(token: BugCaptureTokenItem): string {
  if (token.revokedAt) return tr('отозван');
  const until = new Date(token.expiresAt);
  const date = until.toLocaleString(intlLocale(), { dateStyle: 'short', timeStyle: 'short' });
  return until.getTime() <= Date.now()
    ? tr('истёк {v0}', { v0: date })
    : tr('действует до {v0}', { v0: date });
}

async function loadCaptureTokens(): Promise<void> {
  if (!api.bugCaptureTokens) return;
  const generation = ++tokenGeneration;
  standAccount.value = null;
  tokensLoading.value = true;
  try {
    const res = await api.bugCaptureTokens();
    if (generation !== tokenGeneration) return;
    standAccount.value = res.standAccount;
    captureTokens.value = res.items;
  } catch (e) {
    if (generation === tokenGeneration) toast.error(e instanceof Error ? e.message : tr('Не удалось загрузить токены'));
  } finally {
    if (generation === tokenGeneration) tokensLoading.value = false;
  }
}

async function handleCreateToken(): Promise<void> {
  if (!canCreateToken.value || !api.createBugCaptureToken) return;
  const generation = tokenGeneration;
  tokenCreating.value = true;
  clearTokenSecret();
  try {
    const res = await api.createBugCaptureToken({ name: tokenName.value.trim(), allowedOrigins: tokenOrigins.value });
    if (generation !== tokenGeneration) {
      if (open.value && tab.value === 'external') void loadCaptureTokens();
      return;
    }
    createdTokenPlain.value = res.token;
    createdTokenId.value = res.item.id;
    captureTokens.value = [res.item, ...captureTokens.value];
    tokenName.value = '';
    tokenOriginsText.value = '';
    toast.success(tr('Токен создан. Скопируйте его до закрытия вкладки.'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось создать токен'));
  } finally {
    tokenCreating.value = false;
  }
}

async function copyCreatedToken(): Promise<void> {
  const token = createdTokenPlain.value;
  if (!token) return;
  try {
    if (!navigator.clipboard?.writeText) {
      throw new Error(tr('Clipboard API недоступен'));
    }
    await navigator.clipboard.writeText(token);
    if (createdTokenPlain.value !== token) return;
    tokenCopied.value = true;
    toast.success(tr('Токен скопирован'));
  } catch {
    toast.error(tr('Разрешите браузеру доступ к буферу обмена и повторите. Если скопировать не удаётся, отзовите токен.'));
  }
}

async function handleRevokeToken(token: BugCaptureTokenItem): Promise<void> {
  if (!api.revokeBugCaptureToken || revokingId.value != null) return;
  const ok = await confirmAction(tr('Отозвать токен «{v0}»?', { v0: token.name }), {
    effect: tr('Внешний стенд или расширение с этим токеном больше не сможет отправлять багрепорты.'),
    scope: tr('Только токен «{v0}» ({v1}…). Уже отправленные репорты сохранятся.', { v0: token.name, v1: token.tokenPrefix }),
    undo: tr('Восстановить отозванный токен нельзя — при необходимости выпустите новый.'),
  }, { confirmLabel: tr('Отозвать'), destructive: true });
  if (!ok) return;
  revokingId.value = token.id;
  try {
    await api.revokeBugCaptureToken(token.id);
    if (createdTokenId.value === token.id) clearTokenSecret();
    captureTokens.value = captureTokens.value.map((t) => (t.id === token.id ? { ...t, revokedAt: new Date().toISOString() } : t));
    toast.success(tr('Токен отозван'));
  } catch (e) {
    toast.error(e instanceof Error ? e.message : tr('Не удалось отозвать токен'));
  } finally {
    revokingId.value = null;
  }
}

watch(tab, (t) => {
  if (t !== 'external') {
    tokenGeneration++;
    clearTokenSecret();
  }
  if (!open.value) return;
  if (t === 'mine') void loadMine();
  if (t === 'external') void loadCaptureTokens();
}, { immediate: true });
function resetCapture(): void {
  captureGeneration++;
  finishMarkup();
  cancelRecording();
  recordingStarting.value = false;
  editedScreenshot.value = null;
  preparingScreenshot.value = false;
  screenshotFailed.value = false;
}
watch(() => props.screenshot, resetCapture);
onBeforeUnmount(() => { tokenGeneration++; clearTokenSecret(); resetCapture(); clearRecordedVideo(); clearPending(); });
watch(open, (isOpen) => {
  resetCapture();
  if (!isOpen) {
    tokenGeneration++;
    clearTokenSecret();
    clearRecordedVideo();
    return;
  }
  // Отказ от снимка относится ко всему черновику, а создание задачи подтверждают заново.
  sendToIntake.value = false;
  const prevTab = tab.value;
  const nextTab = resolveInitialTab();
  tab.value = nextTab;
  openedId.value = null;
  if (prevTab === nextTab) {
    if (nextTab === 'mine') void loadMine();
    else if (nextTab === 'external') void loadCaptureTokens();
  }
});

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString(intlLocale(), {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="w-[min(52rem,calc(100vw-2rem))] max-w-none" data-bug-ignore>
      <DialogHeader>
        <DialogTitle class="flex items-center gap-2.5">
          <GlassIcon name="bug" :size="24" /> {{ tr('Сообщить о проблеме') }} </DialogTitle>
        <!-- Обещание снимка даётся, только когда снимок есть: раньше окно
             утверждало «скриншот сделан автоматически» и тут же сообщало, что
             снимок не получился. -->
        <DialogDescription>
          <template v-if="tab === 'new'">
            <template v-if="screenshotPreview">{{ tr('Скриншот экрана сделан автоматически.') }} </template> {{ tr('Опишите, что вы делали и что пошло не так — репорт с технической диагностикой уйдёт ответственному.') }}
          </template>
          <template v-else-if="tab === 'mine'">
            {{ tr('Отправленные репорты и ответы по ним. Здесь же можно дослать снимок или файл.') }}
          </template>
          <template v-else>
            {{ tr('Здесь можно выпустить токен для отправки отчётов в «Разбор» и отозвать его.') }}
          </template>
        </DialogDescription>
      </DialogHeader>

      <div class="border-b border-border pb-2">
        <SegmentedControl
          v-model="tab"
          :options="tabOptions"
          mode="tab"
          size="default"
          :aria-label="tr('Разделы окна багрепорта')"
        />
      </div>

      <!-- ─── новый репорт ─── -->
      <template v-if="tab === 'new'">
        <!-- превью снимка: рамка как у окна, чтобы читалось «это снимок» -->
        <div class="overflow-hidden rounded-lg border border-border bg-muted/30">
          <img
            v-if="screenshotPreview"
            :src="screenshotPreview"
            :alt="tr('Автоматический скриншот экрана')"
            class="max-h-56 w-full object-contain"
          />
          <div v-else class="flex items-center gap-2 px-3 py-6 text-sm text-muted-foreground">
            <ImageOff class="size-4 shrink-0" /> {{ tr('Репорт уйдёт без снимка, с текстом и технической диагностикой.') }} </div>
        </div>

        <ImageMarkupDialog v-if="markup" v-bind="markup" @finish="finishMarkup" />
        <Banner v-if="screenshotFailed && attachScreenshot" tone="danger"> {{ tr('Последние пометки не сохранились. Повторите правки или отключите снимок.') }} </Banner>
        <div class="flex flex-wrap items-center gap-2">
          <Button v-if="screenshotPreview" type="button" variant="outline" size="sm" :disabled="sending || preparingScreenshot" @click="reviewScreenshot"> {{ tr('Пометки и скрытие данных') }} </Button>
          <Button
            type="button"
            :variant="recordingActive ? 'destructive' : 'outline'"
            size="sm"
            :disabled="sending || recordingStarting"
            data-test="bug-record-screen-btn"
            @click="toggleScreenRecording"
          >
            <Square v-if="recordingActive" class="size-3.5" />
            <Video v-else class="size-3.5" />
            <template v-if="recordingActive">{{ tr('Остановить (') }}{{ formatTimer(recordingSec) }} / 02:00)</template>
            <template v-else>{{ recordedVideo ? tr('Перезаписать экран') : tr('Запись экрана (до 2 мин)') }}</template>
          </Button>
          <Button
            v-if="recordedVideo && !recordingActive && !recordingStarting"
            type="button"
            variant="destructive-soft"
            size="sm"
            :disabled="sending"
            :aria-label="tr('Удалить запись экрана')"
            @click="clearRecordedVideo"
          >
            <Trash2 class="size-3.5" /> {{ tr('Убрать запись') }} </Button>
        </div>
        <div
          v-if="recordedVideo && !recordingActive"
          class="overflow-hidden rounded-lg border border-border bg-muted/30 p-2"
          data-test="bug-video-preview"
        >
          <p class="mb-1 text-xs text-muted-foreground"> {{ tr('Запись экрана ·') }} {{ formatTimer(recordedVideo.durationSec) }} {{ tr('· приложится к репорту и задаче в «Разборе»') }} </p>
          <video :src="recordedVideo.url" controls class="max-h-48 w-full rounded bg-background" />
        </div>
        <label v-if="screenshot" class="flex min-h-6 cursor-pointer items-center gap-2 text-sm">
          <Checkbox
            :model-value="attachScreenshot"
            :disabled="sending || preparingScreenshot"
            :aria-label="tr('Приложить снимок экрана')"
            data-test="bug-attach-screenshot"
            @update:model-value="(v) => (attachScreenshot = v === true)"
          />
          <span>{{ tr('Приложить снимок экрана') }}</span>
        </label>
        <p class="text-xs text-muted-foreground">
          {{ tr('В репорт войдут сведения о браузере, последние ошибки и статистика запросов к API за две минуты.') }}
        </p>

        <!-- Вставку и перетаскивание ловим на всей форме: файл кладут, не
             целясь в поле ввода. -->
        <div
          class="flex flex-col gap-1.5 rounded-lg border p-2 transition-colors"
          :class="dragOver ? 'border-primary bg-primary/5' : 'border-transparent'"
          @paste="onPaste"
          @dragover.prevent="dragOver = true"
          @dragleave="dragOver = false"
          @drop.prevent="onDrop"
        >
          <label for="bug-desc" class="text-sm font-medium">{{ tr('Что произошло?') }}</label>
          <Textarea
            id="bug-desc"
            v-model="description"
            :rows="4"
            :placeholder="tr('Например: открыл почту, нажал на письмо — справа осталась белая пустота. Окно развёрнуто на весь экран.')"
            autofocus
          />

          <label v-if="currentUser?.isStaff && sectionOpen('dev')" class="flex min-h-6 cursor-pointer items-center gap-2 py-1 text-sm">
            <Checkbox
              :model-value="sendToIntake"
              :disabled="sending"
              :aria-label="tr('Создать задачу «Баг» в «Разборе» разработки')"
              data-test="bug-send-to-intake"
              @update:model-value="(v) => (sendToIntake = v === true)"
            />
            <span>{{ tr('Создать задачу «Баг» в «Разборе» разработки') }}</span>
          </label>
          <div v-if="taskEnabled" class="grid gap-2 rounded-md border p-3 text-sm">
            <p class="text-xs text-muted-foreground"> {{ tr('Описание, шаги, ожидаемый результат, снимок и запись экрана попадут в задачу в «Разборе». Исполнителем станет ответственный за баги.') }} </p>
            <label for="bug-steps">{{ tr('Шаги воспроизведения') }}</label>
            <Textarea id="bug-steps" v-model="steps" :rows="2" :maxlength="10000" :disabled="sending" />
            <label for="bug-expected">{{ tr('Ожидаемый результат') }}</label>
            <Textarea id="bug-expected" v-model="expected" :rows="2" :maxlength="10000" :disabled="sending" />
            <label for="bug-due">{{ tr('Срок задачи') }}</label>
            <Input id="bug-due" v-model="dueAt" type="date" :disabled="sending" />
          </div>
          <!-- Что уйдёт вместе с репортом. Автоснимок один, а этих — сколько нужно. -->
          <div class="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="xs"
              class="h-auto gap-1 px-2 py-1 text-muted-foreground shadow-none hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
              :disabled="totalAttachedCount >= MAX_FILES"
              @click="pickFiles"
            >
              <Plus class="size-3.5" /> {{ tr('Приложить снимки или файлы') }}
            </Button>
            <span class="text-xs text-muted-foreground">
              {{ tr('можно вставить из буфера или перетащить сюда · до') }} {{ MAX_FILES }} {{ tr('файлов, каждый до') }} {{ MAX_FILE_MB }} {{ tr('МБ') }}
              <template v-if="totalAttachedCount"> {{ tr('· выбрано') }} {{ totalAttachedCount }}</template>
            </span>
          </div>

          <ul v-if="pending.length" class="flex flex-wrap gap-1">
            <li
              v-for="p in pending"
              :key="p.key"
              class="flex max-w-56 items-center gap-1 rounded border border-border bg-muted/40 py-0.5 pl-0.5 pr-1"
            >
              <img v-if="p.preview" :src="p.preview" :alt="p.name" class="size-7 rounded object-cover" />
              <Paperclip v-else class="mx-1 size-3.5 shrink-0 text-muted-foreground" />
              <span class="min-w-0 truncate text-xs" :title="p.name">{{ p.name }}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                class="size-6 shrink-0 text-muted-foreground hover:bg-background hover:text-foreground [&_svg:not(.v5b-glass-icon)]:size-3.5"
                :aria-label="tr('Убрать {v0}', { v0: p.name })"
                @click="dropPending(p.key)"
              >
                <X class="size-3.5" />
              </Button>
            </li>
          </ul>

          <p class="text-xs text-muted-foreground"> {{ tr('Вместе с репортом уйдут: версия сборки, размер окна, открытый раздел и последние ошибки консоли браузера. Пароли и куки не отправляются.') }} </p>
        </div>

        <div class="flex justify-end gap-2">
          <Button type="button" variant="outline" size="default" :disabled="sending" @click="open = false">{{ tr('Отмена') }}</Button>
          <Button type="button" variant="default" size="default" :disabled="submitBlocked" @click="submit">
            <Loader2 v-if="sending" class="size-4 animate-spin" />
            {{ sending ? tr('Отправляем…') : tr('Отправить репорт') }}
          </Button>
        </div>
      </template>

      <!-- ─── мои репорты ─── -->
      <template v-else-if="tab === 'mine'">
        <p v-if="mineLoading" class="py-6 text-center text-sm text-muted-foreground">{{ tr('Загрузка…') }}</p>
        <p v-else-if="mine.length === 0" class="py-6 text-center text-sm text-muted-foreground"> {{ tr('Вы ещё не отправляли репортов.') }} </p>
        <div v-else class="grid max-h-[70vh] gap-3 sm:grid-cols-[14rem_minmax(0,1fr)]">
          <ul class="min-h-0 overflow-y-auto pr-1">
            <li v-for="r in mine" :key="r.id">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                :selected="r.id === openedId"
                :aria-pressed="r.id === openedId"
                class="mb-1 h-auto w-full flex-col items-stretch justify-start gap-0.5 whitespace-normal rounded-md px-2 py-1.5 text-left font-normal focus-visible:focus-ring-inset motion-safe:active:translate-y-0"
                @click="openedId = r.id"
              >
                <div class="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span>#{{ r.id }}</span>
                  <span>{{ fmtDate(r.createdAt) }}</span>
                  <span
                    class="ml-auto rounded-full px-1.5 py-px font-medium"
                    :class="r.status === 'open'
                      ? 'bg-status-warning-bg text-status-warning-fg'
                      : 'bg-status-success-bg text-status-success-fg'"
                  >{{ r.status === 'open' ? tr('в работе') : tr('решён') }}</span>
                </div>
                <span class="line-clamp-2 block text-xs">{{ r.description || tr('Без описания') }}</span>
              </Button>
            </li>
          </ul>

          <div v-if="opened" class="flex min-h-0 flex-col gap-3 overflow-y-auto">
            <section class="rounded-lg border border-border bg-muted/40 px-3 py-2">
              <p class="whitespace-pre-wrap text-sm leading-relaxed">
                {{ opened.description || tr('Без описания') }}
              </p>
            </section>

            <Banner
              v-if="opened.status === 'resolved'"
              tone="success"
              :title="tr('Устранён {v0}', { v0: opened.resolvedAt ? fmtDate(opened.resolvedAt) : '' }).trim()"
            >
              <p v-if="opened.resolutionComment" class="whitespace-pre-wrap">
                {{ opened.resolutionComment }}
              </p>
            </Banner>

            <BugFiles :key="`files-${opened.id}`" :report-id="opened.id" />
            <BugThread
              :key="`thread-${opened.id}`"
              :report-id="opened.id"
              :me-id="currentUser?.id ?? null"
            />
          </div>
        </div>
      </template>

      <!-- ─── внешние стенды ─── -->
      <template v-else>
        <div class="flex flex-col gap-3 text-sm" data-test="bug-external-panel">
          <p class="text-xs text-muted-foreground">
            <template v-if="standAccount">{{ tr('Токен служебной учётной записи храните только на сервере стенда.') }}</template>
            <template v-else>{{ tr('Персональный токен предназначен для расширения браузера. Виджету нужен отдельный серверный токен стенда.') }}</template>
            {{ tr('Токен действует 90 дней. Никогда не вставляйте его в клиентский код сайта.') }}
          </p>
          <div class="grid gap-2 rounded-lg border border-border bg-muted/20 p-3 sm:grid-cols-2">
            <div class="flex flex-col gap-1">
              <label for="bug-token-name" class="text-xs font-medium">{{ tr('Название стенда или устройства') }}</label>
              <Input id="bug-token-name" v-model="tokenName" maxlength="120" :placeholder="tr('Например, Chrome · тестирование')" />
            </div>
            <div class="flex flex-col gap-1">
              <label for="bug-token-origins" class="text-xs font-medium">{{ tr('Разрешённые адреса (origin)') }}</label>
              <Input
                id="bug-token-origins"
                v-model="tokenOriginsText"
                required
                aria-describedby="bug-origin-help"
                :placeholder="standAccount ? 'https://staging.example.com' : 'chrome-extension://…'"
              />
              <p id="bug-origin-help" class="text-xs text-muted-foreground">
                {{ standAccount ? tr('Укажите HTTPS-адрес стенда без пути.') : tr('Скопируйте адрес с идентификатором из окна расширения.') }}
                {{ tr('Несколько адресов разделите запятой.') }}
              </p>
            </div>
            <div class="sm:col-span-2 flex justify-end">
              <Button type="button" variant="default" size="sm" :disabled="!canCreateToken" @click="handleCreateToken">
                <Plus class="size-3.5" /> {{ tr('Выпустить токен') }}
              </Button>
            </div>
          </div>

          <div
            v-if="createdTokenPlain"
            class="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 p-2.5"
          >
            <p class="min-w-0 flex-1 text-xs">{{ tr('Новый токен можно скопировать до закрытия этой вкладки.') }}</p>
            <Button type="button" size="sm" variant="outline" @click="copyCreatedToken">
              <Check v-if="tokenCopied" class="size-3.5" />
              <Copy v-else class="size-3.5" />
              {{ tokenCopied ? tr('Скопировано') : tr('Копировать') }}
            </Button>
          </div>

          <p v-if="tokensLoading" class="text-xs text-muted-foreground">{{ tr('Загрузка токенов…') }}</p>
          <ul v-else-if="captureTokens.length" class="flex max-h-56 flex-col gap-1.5 overflow-y-auto">
            <li
              v-for="t in captureTokens"
              :key="t.id"
              class="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2"
            >
              <div class="min-w-0">
                <p class="truncate text-xs font-medium text-foreground">
                  {{ t.name }} <span class="text-muted-foreground">({{ t.tokenPrefix }}…)</span>
                </p>
                <p class="break-all text-xs text-muted-foreground">
                  {{ t.allowedOrigins.length ? t.allowedOrigins.join(', ') : tr('Адреса из настроек сервера') }}
                </p>
                <p class="text-xs text-muted-foreground">{{ tokenStatus(t) }}</p>
              </div>
              <Button
                v-if="!t.revokedAt"
                type="button"
                size="icon-sm"
                variant="destructive-soft"
                class="[&_svg:not(.v5b-glass-icon)]:size-3.5"
                :aria-label="tr('Отозвать токен')"
                :disabled="revokingId === t.id"
                @click="handleRevokeToken(t)"
              >
                <Trash2 class="size-3.5" />
              </Button>
            </li>
          </ul>
          <p v-else class="text-xs text-muted-foreground">{{ tr('Токенов внешнего захвата пока нет.') }}</p>
        </div>
      </template>
    </DialogContent>
  </Dialog>
</template>
