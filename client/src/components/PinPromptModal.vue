<script setup lang="ts">
import { ref } from 'vue';
import { Lock, X } from 'lucide-vue-next';

const props = defineProps<{
  roomCode: string;
  reason?: 'missing' | 'invalid';
  attemptsRemaining?: number;
  retryAfterSec?: number;
}>();

const emit = defineEmits<{
  submit: [pin: string];
  cancel: [];
}>();

const pinInput = ref('');

function handleSubmit() {
  if (!pinInput.value.trim()) return;
  emit('submit', pinInput.value.trim());
}
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
    @click.self="emit('cancel')"
  >
    <div
      class="w-full max-w-sm rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900"
    >
      <div class="flex items-start justify-between gap-3">
        <div class="flex items-center gap-3">
          <div class="flex h-10 w-10 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-500">
            <Lock class="h-5 w-5" />
          </div>
          <div>
            <h3 class="text-base font-bold text-slate-900 dark:text-white">Room PIN Required</h3>
            <p class="text-xs text-slate-500 dark:text-slate-400">
              Room <span class="font-mono font-semibold">{{ props.roomCode }}</span> is PIN-protected.
            </p>
          </div>
        </div>
        <button
          type="button"
          class="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          @click="emit('cancel')"
        >
          <X class="h-4 w-4" />
        </button>
      </div>

      <form class="mt-5 space-y-4" @submit.prevent="handleSubmit">
        <div>
          <label class="block text-xs font-medium text-slate-600 dark:text-slate-300">
            Enter 4–8 character PIN
          </label>
          <input
            v-model="pinInput"
            type="password"
            inputmode="text"
            autocomplete="one-time-code"
            maxlength="8"
            autofocus
            placeholder="••••"
            class="mt-1.5 w-full rounded-xl border border-slate-300 bg-slate-50 px-4 py-3 text-center font-mono text-lg tracking-[0.25em] text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
        </div>

        <p
          v-if="retryAfterSec"
          class="rounded-xl bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-300"
        >
          Too many failed attempts. Try again in {{ retryAfterSec }}s.
        </p>
        <p
          v-else-if="reason === 'invalid'"
          class="rounded-xl bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-300"
        >
          Incorrect PIN.
          <span v-if="attemptsRemaining !== undefined">
            {{ attemptsRemaining }} attempt{{ attemptsRemaining === 1 ? '' : 's' }} remaining.
          </span>
        </p>

        <div class="flex gap-2">
          <button
            type="button"
            class="min-h-11 flex-1 rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            @click="emit('cancel')"
          >
            Cancel
          </button>
          <button
            type="submit"
            :disabled="!pinInput.trim()"
            class="min-h-11 flex-1 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-50"
          >
            Unlock & Join
          </button>
        </div>
      </form>
    </div>
  </div>
</template>
