<script lang="ts">
export type Question = { key: string; title: string; options: string[] }
</script>

<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  questions: Question[]
  replies: ReadonlyMap<string, ReadonlyMap<string, string>>
  desktop?: boolean
  canDraft?: boolean
}>()
defineEmits<{ desktop: []; draft: [text: string] }>()

const cards = computed(() => props.questions.map(question => {
  const answer = props.replies.get(question.key)?.get(question.title)
  return {
    ...question,
    answer,
    answerIsOption: answer !== undefined && question.options.includes(answer),
  }
}))
const needsDesktop = computed(() => cards.value.some(card => card.answer === undefined))
</script>

<template>
  <div class="question-group">
    <ol class="question-list" role="list">
      <li v-for="(question, index) in cards" :key="question.key" class="question-card">
        <h3 class="question-title">
          <span class="question-number">{{ index + 1 }}</span>
          <span>{{ question.title }}</span>
        </h3>

        <ul v-if="question.options.length" class="question-options" role="list">
          <li v-for="(option, optionIndex) in question.options" :key="optionIndex" class="question-option"
            :class="{ 'is-selected': question.answer === option }">
            <span>{{ option }}</span>
            <button v-if="canDraft && question.answer === undefined" class="text-button" type="button"
              @click="$emit('draft', option)">填入草稿</button>
            <span v-if="question.answer === option" class="question-selected">已选</span>
          </li>
        </ul>

        <div v-if="question.answer !== undefined && !question.answerIsOption" class="question-answer">
          <span>已回答</span>
          <p>{{ question.answer }}</p>
        </div>
      </li>
    </ol>
    <p v-if="needsDesktop" class="question-desktop-note">
      {{ canDraft ? '选项仅填入当前浏览器的草稿，仍需在电脑上回答。' : '请在电脑上查看或回答。' }}
      <button v-if="desktop" type="button" class="text-button" @click="$emit('desktop')">会话控制</button>
    </p>
  </div>
</template>
