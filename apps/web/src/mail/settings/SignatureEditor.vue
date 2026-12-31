<script setup lang="ts">
// Rich-text редактор подписи: contenteditable + панель (жирный/курсив/подчёркнутый,
// цвет текста, цвет фона, ссылка, картинка-логотип, очистка формата). Значение —
// HTML-строка (v-model), безопасность — sanitizeHtml на входе и выходе.
// Логотип встраивается data:URI; крупные файлы уменьшаются через canvas.
import { onMounted, reactive, ref, watch } from 'vue';
import { sanitizeHtml, isHtmlEmpty } from '../rich-text';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';
import { openPromptDialog } from '@/lib/confirm-dialog';
import { currentUser } from '../../auth';
import {
  Bold, Italic, Underline, Link as LinkIcon, ImagePlus, RemoveFormatting, Baseline, Highlighter,
  Wand2, PenLine,
} from '@/components/icons';
import { t } from '@/i18n';

const props = defineProps<{ modelValue: string; placeholder?: string }>();
const emit = defineEmits<{ (e: 'update:modelValue', v: string): void }>();

const editorEl = ref<HTMLDivElement | null>(null);
const fileEl = ref<HTMLInputElement | null>(null);

const MAX_LOGO_FILE = 512 * 1024;  // предел исходного файла (512 КБ)
const MAX_LOGO_W = 480;            // логотип ужимается до этой ширины
const MAX_LOGO_H = 160;            // и этой высоты (пропорционально)

function currentHtml(): string {
  return editorEl.value?.innerHTML ?? '';
}

function emitChange(): void {
  const html = sanitizeHtml(currentHtml());
  emit('update:modelValue', isHtmlEmpty(html) ? '' : html);
}

function onPaste(e: ClipboardEvent): void {
  const html = e.clipboardData?.getData('text/html');
  if (!html) return;
  e.preventDefault();
  const clean = sanitizeHtml(html);
  if (clean) {
    if (!(typeof document.execCommand === 'function' && document.execCommand('insertHTML', false, clean))) {
      const container = editorEl.value;
      if (container) {
        const doc = new DOMParser().parseFromString(`<div>${clean}</div>`, 'text/html');
        const wrapper = doc.body.firstElementChild;
        if (wrapper) {
          const frag = document.createDocumentFragment();
          while (wrapper.firstChild) frag.appendChild(wrapper.firstChild);
          const sel = window.getSelection();
          if (sel && sel.rangeCount > 0 && container.contains(sel.anchorNode)) {
            const range = sel.getRangeAt(0);
            range.deleteContents();
            range.insertNode(frag);
            range.collapse(false);
          } else {
            container.appendChild(frag);
          }
        }
      }
    }
  }
  emitChange();
}

// Внешнее значение → редактор (только если реально отличается, чтобы не сбивать курсор).
watch(
  () => props.modelValue,
  (v) => {
    const el = editorEl.value;
    if (el && sanitizeHtml(el.innerHTML) !== sanitizeHtml(v)) el.innerHTML = sanitizeHtml(v);
  },
);

onMounted(() => {
  const el = editorEl.value;
  if (el) el.innerHTML = sanitizeHtml(props.modelValue);
});

function exec(command: string, value?: string): void {
  editorEl.value?.focus();
  // styleWithCSS → span style=… вместо <font> (проходит санитайзер со style-атрибутом).
  document.execCommand('styleWithCSS', false, 'true');
  document.execCommand(command, false, value);
  emitChange();
}

async function createLink(): Promise<void> {
  const sel = window.getSelection();
  const savedRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null;
  const url = await openPromptDialog({
    title: t('Вставить ссылку'),
    message: t('Адрес ссылки (https://…):'),
    defaultValue: 'https://',
    placeholder: 'https://',
    required: true,
    confirmLabel: t('Вставить'),
  });
  const trimmed = (url ?? '').trim();
  if (!trimmed || trimmed === 'https://') return;
  if (!/^https?:\/\//i.test(trimmed)) { toast.error(t('Ссылка должна начинаться с http(s)://')); return; }
  editorEl.value?.focus();
  const restored = window.getSelection();
  if (restored && savedRange) {
    restored.removeAllRanges();
    restored.addRange(savedRange);
  }
  exec('createLink', trimmed);
}

// ── логотип: файл → (уменьшение через canvas) → data:URI → в позицию курсора ──
function pickImage(): void {
  fileEl.value?.click();
}

async function fileToDataUri(file: File): Promise<string> {
  const raw = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error(t('Не удалось прочитать файл')));
    r.readAsDataURL(file);
  });
  // SVG превращаем в PNG: Outlook/Gmail не показывают SVG, в том числе cid:.
  const rasterize = file.type === 'image/svg+xml';
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error(t('Не удалось открыть изображение')));
    i.src = raw;
  });
  if (!img.width || !img.height) throw new Error(t('У логотипа не удалось определить размер — сохраните его как PNG'));
  if (!rasterize && img.width <= MAX_LOGO_W && img.height <= MAX_LOGO_H) return raw;
  const scale = Math.min(1, MAX_LOGO_W / img.width, MAX_LOGO_H / img.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(t('Не удалось подготовить логотип — выберите PNG'));
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  // PNG сохраняет прозрачность логотипов; для фото JPEG существенно легче.
  return file.type === 'image/jpeg' ? canvas.toDataURL('image/jpeg', 0.85) : canvas.toDataURL('image/png');
}

async function onFilePicked(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (!/^image\/(png|jpe?g|gif|webp|svg\+xml)$/i.test(file.type)) {
    toast.error(t('Поддерживаются PNG, JPEG, GIF, WebP, SVG')); return;
  }
  if (file.size > MAX_LOGO_FILE) {
    toast.error(t('Файл больше 512 КБ — выберите логотип поменьше')); return;
  }
  try {
    const uri = await fileToDataUri(file);
    editorEl.value?.focus();
    document.execCommand('insertImage', false, uri);
    emitChange();
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t('Не удалось вставить изображение'));
  }
}

const TOOLBAR_BTN = 'grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground';

// ── Конструктор: поля → аккуратный шаблон (быстрее и ровнее, чем вёрстка руками) ──
const mode = ref<'builder' | 'free'>('free');
const builder = reactive({
  name: '', role: '', company: '', phone: '', email: '', site: '', logo: '',
});

// Имя подставляем из профиля, чтобы конструктор начинался не с пустоты.
onMounted(() => {
  if (!builder.name) builder.name = currentUser.value?.name ?? '';
});

function escapeHtml(v: string): string {
  return v.replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c
  ));
}

function normalizeUrl(raw: string): string {
  const v = raw.trim();
  if (!v) return '';
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
}

/** Итоговый HTML подписи из полей: inline-стили — почтовые клиенты CSS не грузят. */
function builderHtml(): string {
  const name = escapeHtml(builder.name.trim());
  if (!name) return '';
  const role = escapeHtml(builder.role.trim());
  const site = normalizeUrl(builder.site);
  const companyText = escapeHtml(builder.company.trim());
  const company = companyText && site
    ? `<a href="${escapeHtml(site)}" style="color:#2f6bb0;text-decoration:none">${companyText}</a>`
    : companyText;
  const secondary = [role, company].filter(Boolean).join(' · ');
  const contacts: string[] = [];
  if (builder.phone.trim()) contacts.push(escapeHtml(builder.phone.trim()));
  if (builder.email.trim()) {
    const em = escapeHtml(builder.email.trim());
    contacts.push(`<a href="mailto:${em}" style="color:#2f6bb0;text-decoration:none">${em}</a>`);
  }
  if (site && !companyText) {
    contacts.push(`<a href="${escapeHtml(site)}" style="color:#2f6bb0;text-decoration:none">${escapeHtml(site.replace(/^https?:\/\//i, ''))}</a>`);
  }

  const logo = builder.logo
    ? `<div style="margin-bottom:6px"><img src="${builder.logo}" alt="" style="max-height:56px;max-width:220px"></div>`
    : '';
  return sanitizeHtml(
    t('<div>С уважением,</div>')
    + `<div style="margin-top:8px;padding-left:12px;border-left:3px solid #2f6bb0">`
    + logo
    + `<div style="font-weight:600;font-size:14px">${name}</div>`
    + (secondary ? `<div style="color:#667085;font-size:13px">${secondary}</div>` : '')
    + (contacts.length ? `<div style="font-size:13px;margin-top:4px">${contacts.join(' · ')}</div>` : '')
    + `</div>`
  );
}

/** Логотип для конструктора — тот же конвейер уменьшения, что и в свободном виде. */
async function onBuilderLogo(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (!/^image\/(png|jpe?g|gif|webp|svg\+xml)$/i.test(file.type)) {
    toast.error(t('Поддерживаются PNG, JPEG, GIF, WebP, SVG')); return;
  }
  if (file.size > MAX_LOGO_FILE) { toast.error(t('Файл больше 512 КБ')); return; }
  try {
    builder.logo = await fileToDataUri(file);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t('Не удалось загрузить логотип'));
  }
}

/** Применить собранную подпись: она становится значением и открывается для доводки. */
function applyBuilder(): void {
  const html = builderHtml();
  if (!html) { toast.error(t('Заполните хотя бы имя')); return; }
  emit('update:modelValue', html);
  if (editorEl.value) editorEl.value.innerHTML = html;
  mode.value = 'free';
  toast.success(t('Подпись собрана — при желании доведите её в свободном виде'));
}

const FIELD_CLS = 'w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm outline-none focus:border-primary';
</script>

<template>
  <div class="rounded-md border border-input bg-background focus-within:ring-1 focus-within:ring-ring">
    <!-- режим: конструктор (поля → шаблон) или свободный вид -->
    <div class="flex items-center gap-1 border-b border-border px-1.5 py-1">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        :selected="mode === 'builder'"
        :aria-pressed="mode === 'builder'"
        class="gap-1 px-2 [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :class="mode === 'builder' ? '' : 'text-muted-foreground hover:text-foreground'"
        @click="mode = 'builder'"
      ><Wand2 class="size-3.5" /> {{ t('Конструктор') }}</Button>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        :selected="mode === 'free'"
        :aria-pressed="mode === 'free'"
        class="gap-1 px-2 [&_svg:not(.v5b-glass-icon)]:size-3.5"
        :class="mode === 'free' ? '' : 'text-muted-foreground hover:text-foreground'"
        @click="mode = 'free'"
      ><PenLine class="size-3.5" /> {{ t('Свой вид') }}</Button>
    </div>

    <!-- конструктор: поля + живой предпросмотр -->
    <div v-if="mode === 'builder'" class="space-y-3 p-3">
      <div class="grid gap-2 sm:grid-cols-2">
        <input v-model="builder.name" :class="FIELD_CLS" :placeholder="t('Имя и фамилия')" />
        <input v-model="builder.role" :class="FIELD_CLS" :placeholder="t('Должность')" />
        <input v-model="builder.company" :class="FIELD_CLS" :placeholder="t('Компания')" />
        <input v-model="builder.site" :class="FIELD_CLS" :placeholder="t('Сайт (example.com)')" />
        <input v-model="builder.phone" :class="FIELD_CLS" :placeholder="t('Телефон')" />
        <input v-model="builder.email" :class="FIELD_CLS" :placeholder="t('E-mail в подписи')" />
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <label class="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted">
          <ImagePlus class="size-3.5" /> {{ builder.logo ? t('Заменить логотип') : t('Логотип') }}
          <input type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml" class="hidden" @change="onBuilderLogo" />
        </label>
        <Button
          v-if="builder.logo"
          type="button"
          variant="link"
          size="xs"
          class="h-auto p-0 font-normal text-muted-foreground hover:text-foreground"
          @click="builder.logo = ''"
        >{{ t('убрать логотип') }}</Button>
      </div>

      <div v-if="builderHtml()" class="rounded-md border border-dashed border-border p-3">
        <p class="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">{{ t('Предпросмотр') }}</p>
        <!-- eslint-disable-next-line vue/no-v-html — свой же escapeHtml+sanitizeHtml -->
        <div class="text-sm leading-relaxed" v-html="builderHtml()"></div>
      </div>

      <Button
        type="button"
        size="xs"
        @click="applyBuilder"
      >{{ t('Использовать эту подпись') }}</Button>
    </div>

    <!-- панель форматирования -->
    <div v-show="mode === 'free'" class="flex flex-wrap items-center gap-0.5 border-b border-border px-1.5 py-1">
      <Button type="button" variant="ghost" size="icon-xs" class="text-muted-foreground hover:text-foreground" :title="t('Жирный')" :aria-label="t('Жирный')" @mousedown.prevent @click="exec('bold')"><Bold class="size-4" /></Button>
      <Button type="button" variant="ghost" size="icon-xs" class="text-muted-foreground hover:text-foreground" :title="t('Курсив')" :aria-label="t('Курсив')" @mousedown.prevent @click="exec('italic')"><Italic class="size-4" /></Button>
      <Button type="button" variant="ghost" size="icon-xs" class="text-muted-foreground hover:text-foreground" :title="t('Подчёркнутый')" :aria-label="t('Подчёркнутый')" @mousedown.prevent @click="exec('underline')"><Underline class="size-4" /></Button>
      <span class="mx-1 h-4 w-px bg-border"></span>
      <label class="relative" :title="t('Цвет текста')">
        <span :class="TOOLBAR_BTN"><Baseline class="size-4" /></span>
        <input type="color" class="absolute inset-0 size-full cursor-pointer opacity-0" @input="exec('foreColor', ($event.target as HTMLInputElement).value)" />
      </label>
      <label class="relative" :title="t('Цвет фона (выделение)')">
        <span :class="TOOLBAR_BTN"><Highlighter class="size-4" /></span>
        <input type="color" value="#fff59d" class="absolute inset-0 size-full cursor-pointer opacity-0" @input="exec('hiliteColor', ($event.target as HTMLInputElement).value)" />
      </label>
      <span class="mx-1 h-4 w-px bg-border"></span>
      <Button type="button" variant="ghost" size="icon-xs" class="text-muted-foreground hover:text-foreground" :title="t('Ссылка')" :aria-label="t('Ссылка')" @mousedown.prevent @click="createLink"><LinkIcon class="size-4" /></Button>
      <Button type="button" variant="ghost" size="icon-xs" class="text-muted-foreground hover:text-foreground" :title="t('Вставить логотип / картинку')" :aria-label="t('Вставить картинку')" @mousedown.prevent @click="pickImage"><ImagePlus class="size-4" /></Button>
      <span class="mx-1 h-4 w-px bg-border"></span>
      <Button type="button" variant="ghost" size="icon-xs" class="text-muted-foreground hover:text-foreground" :title="t('Очистить форматирование')" :aria-label="t('Очистить форматирование')" @mousedown.prevent @click="exec('removeFormat')"><RemoveFormatting class="size-4" /></Button>
      <input ref="fileEl" type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml" class="hidden" @change="onFilePicked" />
    </div>

    <!-- редактируемая область -->
    <div
      v-show="mode === 'free'"
      ref="editorEl"
      contenteditable="true"
      class="sig-editor min-h-[130px] max-h-[300px] overflow-y-auto px-3 py-2 text-sm leading-relaxed outline-none"
      :data-placeholder="placeholder ?? t('С уважением, …')"
      @input="emitChange"
      @paste="onPaste"
      @blur="emitChange"
    ></div>
  </div>
</template>

<style scoped>
.sig-editor:empty::before {
  content: attr(data-placeholder);
  color: var(--muted-foreground, #9ca3af);
  pointer-events: none;
}
.sig-editor :deep(img) {
  max-width: 100%;
  height: auto;
}
.sig-editor :deep(a) {
  color: var(--primary, #2563eb);
  text-decoration: underline;
}
</style>
