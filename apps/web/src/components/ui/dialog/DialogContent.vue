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
import { BrandEdge } from '@avateam/design-kit/vue';
import { X } from '@/components/icons';
import { cn } from '@/lib/utils';
import { t } from '@/i18n';
import { DIALOG_DESCRIPTION_REGISTER_KEY } from './description-context';

// description — скрытое описание для скринридеров (убирает a11y-warning reka,
// когда явного DialogDescription нет). Если в слоте есть <DialogDescription>,
// запасное скрытое описание не рендерится и не дублирует id.
defineOptions({ inheritAttrs: false });

const props = defineProps<
  DialogContentProps & {
    class?: HTMLAttributes['class'];
    overlayClass?: HTMLAttributes['class'];
    description?: string;
  }
>();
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
  const { class: _ignored, overlayClass: _ov, description: _d, ...rest } = props;
  return rest;
});
const forwarded = useForwardPropsEmits(delegated, emits);

// grid-cols-[minmax(0,1fr)] в классах окна: колонка не шире окна. Без неё сетка
// растягивалась по самому широкому содержимому — в «Новой странице» вики это
// список папок с длинным названием, — и «Создать» уезжала за правый край
// (GitLab #400).
</script>

<template>
  <DialogPortal>
    <DialogOverlay
      :class="cn(
        'fixed inset-0 z-[var(--z-modal,60)] bg-black/45 backdrop-blur-[3px] data-[state=open]:motion-enter data-[state=closed]:motion-exit motion-safe:data-[state=open]:animate-in motion-safe:data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
        props.overlayClass,
      )"
    />
    <DialogContent
      v-bind="{ ...forwarded, ...$attrs }"
      :class="cn(
        'v5b-dialog fixed left-1/2 top-1/2 z-[var(--z-modal,60)] grid w-full grid-cols-[minmax(0,1fr)] max-w-[min(32rem,calc(100vw-2rem))] max-h-[88vh] -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto border border-border-popover bg-surface-modal p-6 shadow-modal sm:rounded-modal data-[state=open]:motion-enter data-[state=closed]:motion-exit motion-safe:data-[state=open]:animate-in motion-safe:data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95',
        props.class,
      )"
    >
      <BrandEdge class="pointer-events-none absolute inset-x-0 top-0" />
      <DialogDescription v-if="showFallbackDescription" class="sr-only">{{ props.description ?? t('Диалоговое окно') }}</DialogDescription>
      <slot />
      <DialogClose
        class="absolute right-3.5 top-3.5 rounded-lg p-1.5 text-muted-foreground transition-colors motion-hover hover:bg-muted hover:text-foreground outline-none focus-visible:focus-ring disabled:pointer-events-none cursor-pointer"
      >
        <X class="size-4" />
        <span class="sr-only">{{ t('Закрыть') }}</span>
      </DialogClose>
    </DialogContent>
  </DialogPortal>
</template>
