<script setup lang="ts">
import { computed, provide, ref, type HTMLAttributes } from 'vue';
import {
  DialogClose,
  DialogContent,
  type DialogContentEmits,
  type DialogContentProps,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  useForwardPropsEmits,
} from 'reka-ui';
import { X } from '@/components/icons';
import { cn } from '@/lib/utils';
import { type SheetVariants, sheetVariants } from '.';
import { t } from '@/i18n';
import { DIALOG_DESCRIPTION_REGISTER_KEY } from '../dialog/description-context';

// side — сторона, с которой выезжает панель (по умолчанию 'right').
// description — скрытое описание для скринридеров (убирает a11y-warning reka).
// Если в слоте есть <DialogDescription>, запасное скрытое описание не дублируется.
defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<
    DialogContentProps & {
      class?: HTMLAttributes['class'];
      side?: SheetVariants['side'];
      description?: string;
      // Переопределение классов фоновой подложки (затемнение/блюр).
      // По умолчанию — тёмный оверлей; передайте 'bg-transparent', чтобы
      // открывать панель «как в Planfix», не затемняя остальной экран.
      overlayClass?: HTMLAttributes['class'];
      /** Панель со своей кнопкой закрытия в заголовке скрывает стандартную. */
      showClose?: boolean;
    }
  >(),
  { side: 'right', showClose: true },
);
const emits = defineEmits<DialogContentEmits>();

const customDescriptionCount = ref(0);
provide(DIALOG_DESCRIPTION_REGISTER_KEY, () => {
  customDescriptionCount.value += 1;
  return () => {
    customDescriptionCount.value = Math.max(0, customDescriptionCount.value - 1);
  };
});
const showFallbackDescription = computed(() => customDescriptionCount.value === 0);

const delegated = computed(() => {
  const { class: _ignored, side: _side, description: _d, overlayClass: _ov, showClose: _close, ...rest } = props;
  return rest;
});
const forwarded = useForwardPropsEmits(delegated, emits);
</script>

<template>
  <DialogPortal>
    <DialogOverlay
      :data-bug-ignore="$attrs['data-bug-ignore']"
      :class="cn(
        'fixed inset-0 z-[var(--z-drawer,50)] data-[state=open]:motion-enter data-[state=closed]:motion-exit motion-safe:data-[state=open]:animate-in motion-safe:data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
        props.overlayClass ?? 'bg-black/45 backdrop-blur-[3px]',
      )"
    />
    <DialogContent v-bind="{ ...forwarded, ...$attrs }" :class="cn(sheetVariants({ side: props.side }), props.class)">
      <DialogDescription v-if="showFallbackDescription" class="sr-only">{{ props.description ?? t('Боковая панель') }}</DialogDescription>
      <slot />
      <DialogClose
        v-if="props.showClose"
        class="absolute right-3.5 top-3.5 rounded-lg p-1.5 text-muted-foreground transition-colors motion-hover hover:bg-muted hover:text-foreground outline-none focus-visible:focus-ring disabled:pointer-events-none cursor-pointer"
      >
        <X class="size-4" />
        <span class="sr-only">{{ t('Закрыть') }}</span>
      </DialogClose>
    </DialogContent>
  </DialogPortal>
</template>
