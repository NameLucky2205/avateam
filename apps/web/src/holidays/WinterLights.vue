<script setup lang="ts">
import { useId } from 'vue';

const pattern = useId();
const bulbs = ['#e26059', '#efad37', '#19a99b', '#f3bd51', '#e67582', '#60aacb', '#efad37', '#1aa998'];
</script>

<template>
  <svg aria-hidden="true" focusable="false" class="pointer-events-none absolute inset-x-0 top-0 z-10 h-3 w-full print:hidden">
    <defs>
      <pattern :id="pattern" width="256" height="12" patternUnits="userSpaceOnUse">
        <path d="M0 0Q128 8 256 0" fill="none" stroke="#477b78" stroke-opacity=".6" stroke-width=".9" />
        <g
          v-for="(color, i) of bulbs" :key="i" :fill="color"
          :transform="`translate(${16 + i * 32} ${4 - ((i - 3.5) / 2) ** 2}) rotate(${(i - 3.5) * 5})`"
        >
          <circle cy="3" r="5" opacity=".14" />
          <path d="M-1.3 0H1.3V2H-1.3Z" fill="#396766" />
          <ellipse cy="4" rx="2.2" ry="2.8" />
          <ellipse cx="-.7" cy="3.5" rx=".7" ry="1.15" fill="#fffde4" opacity=".85" />
        </g>
      </pattern>
    </defs>
    <rect width="100%" height="12" :fill="`url(#${pattern})`" />
  </svg>
</template>
