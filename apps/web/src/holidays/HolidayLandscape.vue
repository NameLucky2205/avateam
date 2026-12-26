<script setup lang="ts">
import { useId } from 'vue';

// Уведомление и предпросмотр могут оказаться на странице одновременно.
const id = useId();
const stars = [[9,28], [28,8], [38,22], [56,16], [71,5], [96,33], [101,12], [115,24], [134,6], [145,29], [171,9], [183,25], [208,14], [217,33], [234,19]];
const lights = [[151,48], [156,51], [162,51], [167,49], [147,62], [153,63], [160,61], [166,58], [170,55], [144,71], [151,75], [159,77], [167,77], [174,75], [178,72]];
</script>

<template>
  <svg viewBox="0 0 240 120" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false" fill="none">
    <defs>
      <linearGradient :id="id + 'sky'" x2="0" y2="1">
        <stop stop-color="#092b42" />
        <stop offset=".48" stop-color="#24657a" />
        <stop offset=".79" stop-color="#91d8cc" />
      </linearGradient>
      <linearGradient :id="id + 'snow'" x2=".28" y2="1">
        <stop stop-color="#f2ffff" />
        <stop offset=".5" stop-color="#b2deeb" />
        <stop offset="1" stop-color="#669ebf" />
      </linearGradient>
      <radialGradient :id="id + 'glow'">
        <stop stop-color="#ffec9e" stop-opacity=".85" />
        <stop offset="1" stop-color="#ffad47" stop-opacity="0" />
      </radialGradient>
      <path :id="id + 'pine'" d="M0-60l-6 16 3-1-8 15 5-2-10 17 7-2L-20 0Q0-5 20 0L9-17l7 2L6-32l5 2-8-15 3 1Z" />
      <path :id="id + 'spark'" d="M0-4Q.4-.5 3.5 0 .4.5 0 4-.4.5-3.5 0-.4-.5 0-4" />
      <g :id="id + 'lamp'">
        <circle r="5" :fill="'url(#' + id + 'glow)'" />
        <circle r="1.25" fill="#fff3ae" />
      </g>
    </defs>

    <path :fill="'url(#' + id + 'sky)'" d="M0 0H240V120H0Z" />
    <g fill="#e1fff9">
      <circle v-for="([x,y], i) in stars" :key="i" :cx="x" :cy="y" :r="i % 3 ? .6 : 1" />
      <use v-for="x in [45, 122, 194]" :key="x" :href="'#' + id + 'spark'" :x="x" :y="x === 122 ? 12 : 29" />
    </g>
    <circle cx="80" cy="21" r="20" :fill="'url(#' + id + 'glow)'" opacity=".45" />
    <path d="M81 13a8 8 0 1 0 7 11 8.6 8.6 0 0 1-7-11" fill="#fff6cb" />
    <path d="M0 51 24 40 56 60 81 48 109 62 142 44 156 53 200 33 240 51V96H0Z" fill="#79b5be" opacity=".55" />
    <path d="M0 47 34 60 63 42 100 65 116 61 133 68 184 45 212 59 240 47V93H0Z" fill="#3f7a8a" />
    <path d="m43 54 20-12 23 14-17-7 1 3-9-5-3 4-2-2Z" fill="#b9e8e7" />
    <g fill="#255665">
      <use v-for="i in 23" :key="i" :href="'#' + id + 'pine'" :transform="`translate(${i * 11 - 10} 89) scale(${.37 + i * 7 % 13 / 32})`" />
    </g>
    <g fill="#123d49">
      <use v-for="(x,i) in [5, 23, 45, 58, 72, 131, 177, 191, 210, 230]" :key="x" :href="'#' + id + 'pine'" :transform="`translate(${x} 94) scale(${.6 + i * 5 % 7 / 10})`" />
    </g>
    <path d="M0 78Q67 96 114 86T240 81V120H0Z" :fill="'url(#' + id + 'snow)'" />

    <!-- Домик, дым из трубы и отражение света на снегу. -->
    <path d="M84 55C73 46 95 47 79 38Q85 38 89 42C94 48 80 46 87 55" fill="#d0edfa" opacity=".5" />
    <path d="M74 71H101V91H74Z" fill="#4a373a" />
    <path d="M99 70 115 52 132 71V91H99Z" fill="#733d31" />
    <path d="M71 72 87 50H116L99 72Z" fill="#9ac8de" />
    <path d="M82 61V52H89V61" fill="#5b3e39" />
    <path d="M81 52H90M70 72 87 50H116L135 72M116 50 97 72" stroke="#edfaff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M72 70Q86 68 99 70L98 73Q83 71 71 73Z" fill="#d0edfa" />
    <ellipse cx="113" cy="82" rx="39" ry="25" :fill="'url(#' + id + 'glow)'" opacity=".8" />
    <path d="M78 77H84V85H78ZM89 77H95V85H89ZM104 76H111V85H104ZM120 76H127V85H120ZM113 62H118V67H113Z" fill="#ffe38d" />
    <path d="M74 80H99M102 80H130M107 76V85M123 76V85" stroke="#a95c32" />
    <path d="M112 92V76Q115.5 73 119 76V92Z" fill="#472e31" />
    <path d="M114 91V77H118V91" fill="#ffb751" />
    <path d="M0 92Q77 84 120 90T240 87V120H0Z" :fill="'url(#' + id + 'snow)'" />
    <ellipse cx="111" cy="91" rx="30" ry="6" :fill="'url(#' + id + 'glow)'" />
    <path d="M118 90C159 99 88 103 154 120H129C87 101 151 100 113 90Z" fill="#faf6d9" opacity=".8" />

    <!-- Заснеженная ель с гирляндой. -->
    <path d="M156 85H162V96H156Z" fill="#573e37" />
    <use :href="'#' + id + 'pine'" transform="translate(159 92) scale(1.25 1.08)" fill="#073b3e" />
    <path d="m151 47 8-20 8 20-7-8-2 2-1-3Zm-6 14 10-17-3 10 5 1Zm28 0-10-17 3 11-2 2Zm-34 15 13-19-4 12 4 1Zm44 16-13-20 3 12Z" fill="#a5d7d9" />
    <path d="M151 48Q160 55 167 49M147 62Q157 66 170 55M144 71Q161 82 178 72" stroke="#e4a654" stroke-width=".8" />
    <use v-for="([x,y], i) in lights" :key="i" :href="'#' + id + 'lamp'" :x="x" :y="y" />
    <circle cx="159" cy="26" r="14" :fill="'url(#' + id + 'glow)'" />
    <path d="m159 18 2.2 5 5.3.5-4 3.8 1.1 5.2-4.6-2.7-4.6 2.7 1.1-5.2-4-3.8 5.3-.5Z" fill="#ffe38d" />

    <path d="M0 83Q63 91 103 120H0ZM240 91Q189 93 141 113L154 120H240Z" :fill="'url(#' + id + 'snow)'" />
    <g fill="#0b3140">
      <use :href="'#' + id + 'pine'" transform="translate(29 111) scale(1.45 1.7)" />
      <use :href="'#' + id + 'pine'" transform="translate(54 111) scale(.8 1.1)" />
      <use :href="'#' + id + 'pine'" transform="translate(197 106) scale(.95 1.1)" />
      <use :href="'#' + id + 'pine'" transform="translate(221 112) scale(1.4 1.8)" />
      <path d="M0 96Q64 103 91 120H0ZM240 96Q187 104 164 120H240Z" />
    </g>
  </svg>
</template>
