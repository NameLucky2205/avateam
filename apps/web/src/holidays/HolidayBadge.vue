<script setup lang="ts">
defineProps<{ icon: string }>();
</script>

<template>
  <span aria-hidden="true" class="pointer-events-none absolute inset-0 select-none print:hidden">
    <svg v-if="['🎅', '🦌', '🐰', '👑', '🎩', '🧢'].includes(icon)" class="absolute -top-1/4 left-0 w-full" viewBox="0 0 40 20" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <g v-if="icon === '🎅'" transform="rotate(-10 20 12)">
        <path d="M5 15Q9 0 23 2Q32 3 36 13L27 10L32 16Z" fill="#db3049" />
        <path d="M29 11L24 7L27 13Z" fill="#af1331" />
        <path d="M6 17Q18 12 30 17" stroke="#92b3cc" stroke-width="6" />
        <path d="M6 16.5Q18 11.5 30 16.5" stroke="#fff" stroke-width="5" />
        <circle cx="36" cy="13" r="3.3" fill="white" stroke="#92b3cc" />
      </g>
      <g v-else-if="icon === '🦌'" stroke="#9e5429" stroke-width="2.6">
        <path d="M12 16Q4 10 5 2M8 11L2 10M6 7L10 3M28 16Q36 10 35 2M32 11L38 10M34 7L30 3" />
        <path d="M8 17Q20 9 32 17" stroke="#c22b36" />
      </g>
      <g v-else-if="icon === '🐰'" fill="#fff" stroke="#c493aa">
        <ellipse cx="11" cy="9" rx="4.6" ry="8.5" transform="rotate(-23 11 9)" />
        <ellipse cx="29" cy="9" rx="4.6" ry="8.5" transform="rotate(23 29 9)" />
        <path d="M10 6L13 13M30 6L27 13" stroke="#f59ebc" stroke-width="3" />
      </g>
      <path v-else-if="icon === '👑'" d="M9 17L6 4L15 10L20 1L25 10L34 4L31 17Q20 14 9 17Z" fill="#ffc845" stroke="#b9760e" />
      <g v-else-if="icon === '🎩'" transform="rotate(9 20 10)">
        <path d="M9 2H31L29 16H11Z" fill="#33384c" stroke="#969ebc" />
        <path d="M11 12H29" stroke="#e95962" stroke-width="4" />
        <path d="M4 16H36" stroke="#272b3c" stroke-width="4" />
      </g>
      <g v-else>
        <path d="M5 15Q6 2 20 2Q34 2 35 15Z" fill="#3c70cf" />
        <path d="M5 15Q12 11 27 15Q2 22 1 17Z" fill="#25488e" />
      </g>
    </svg>
    <span v-else class="absolute -left-1 -top-1 -rotate-12 text-base leading-none">{{ icon }}</span>
  </span>
</template>
