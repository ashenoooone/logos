<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  no: string
  log: string
  role: 'Администратор' | 'Менеджер'
  title: string
  story: string
  value: string
  img: string
  caption?: string
}>()

const base = import.meta.env.BASE_URL.replace(/\/$/, '')
const src = computed(() => (props.img.startsWith('/') ? `${base}${props.img}` : props.img))
</script>

<template>
  <div class="story">
    <header class="story-top">
      <span class="kicker">История {{ no }} · {{ log }}</span>
      <span class="role" :class="role === 'Администратор' ? 'role-admin' : 'role-manager'">{{ role }}</span>
    </header>
    <h1 class="story-title">{{ title }}</h1>
    <p class="story-quote">{{ story }}</p>
    <p class="story-value" :class="role === 'Администратор' ? 'story-value-admin' : 'story-value-manager'">
      <span class="story-value-label">Ценность</span>{{ value }}
    </p>
    <div class="story-body">
      <div class="story-criteria"><slot /></div>
      <figure class="story-mockup" v-motion :initial="{ opacity: 0, y: 24 }" :enter="{ opacity: 1, y: 0, transition: { delay: 150 } }">
        <img :src="src" :alt="`${caption ?? 'Макет'}: ${title}`" />
        <figcaption>{{ caption ?? 'Макет из YouGile' }}</figcaption>
      </figure>
    </div>
  </div>
</template>
