<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useReducedMotion } from '@/composables/useReducedMotion';

// Фирменный момент радости Singularity: при выполнении задачи из чекбокса
// разлетается «фейерверк» цветных искр. Компонент монтируется поверх чекбокса,
// проигрывает анимацию и сам сообщает о завершении (@done) для размонтирования.

const TONES = [
  'bg-status-success-icon', 'bg-status-info-icon', 'bg-status-warning-icon', 'bg-[var(--color-ai-solid)]',
];

const emit = defineEmits<{ (e: 'done'): void }>();
const reduced = useReducedMotion();

interface Particle { tone: string; round: boolean; dx: number; dy: number; rot: number; delay: number }
const particles = ref<Particle[]>([]);
const completed = new Set<number>();
let finished = false;

function finish() {
  if (finished) return;
  finished = true;
  particles.value = [];
  emit('done');
}

function finishParticle(index: number) {
  completed.add(index);
  if (completed.size === particles.value.length) finish();
}

// При отключении анимаций браузер может не прислать animationend.
watch(reduced, (value) => { if (value) finish(); });
onBeforeUnmount(() => { finished = true; });

onMounted(() => {
  if (reduced.value) {
    finish();
    return;
  }
  const count = 7 + Math.floor(Math.random() * 3); // 7..9
  const out: Particle[] = [];
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.7;
    const dist = 22 + Math.random() * 18;
    out.push({
      tone: TONES[i % TONES.length] ?? 'bg-status-success-icon',
      round: i % 2 === 0,
      dx: Math.cos(angle) * dist,
      dy: Math.sin(angle) * dist - 6, // лёгкий уклон вверх
      rot: (Math.random() - 0.5) * 90,
      delay: Math.random() / 15, // доля длительности эффекта
    });
  }
  particles.value = out;
});
</script>

<template>
  <span class="pointer-events-none absolute inset-0 z-20 flex items-center justify-center" aria-hidden="true">
    <span
      v-for="(p, i) in particles" :key="i"
      class="burst-particle absolute"
      :class="[p.tone, p.round ? 'size-1.5 rounded-full' : 'h-2 w-1 rounded-sm']"
      :style="{
        '--dx': p.dx + 'px',
        '--dy': p.dy + 'px',
        '--rot': p.rot + 'deg',
        animationDelay: 'calc(var(--motion-duration-burst) * ' + p.delay + ')',
      }"
      @animationend="finishParticle(i)"
      @animationcancel="finishParticle(i)"
    ></span>
  </span>
</template>

<style scoped>
.burst-particle {
  animation: burst var(--motion-duration-burst) var(--motion-ease-burst) forwards;
  will-change: transform, opacity;
}
@keyframes burst {
  0% { transform: translate(0, 0) scale(0.3) rotate(0); opacity: 0; }
  20% { opacity: 1; }
  100% { transform: translate(var(--dx), var(--dy)) scale(1) rotate(var(--rot)); opacity: 0; }
}
</style>
