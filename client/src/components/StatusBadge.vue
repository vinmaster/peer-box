<script setup lang="ts">
import { computed } from 'vue';
import type { ConnectionBadgeStatus } from '../composables/useSharingRoom';

const props = defineProps<{
  status: ConnectionBadgeStatus;
}>();

const badgeStyle = computed(() => {
  switch (props.status) {
    case 'connected P2P':
      return {
        wrap: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
        dot: 'bg-emerald-500',
        pulse: true,
      };
    case 'connected WS':
      return {
        wrap: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
        dot: 'bg-indigo-500',
        pulse: true,
      };
    case 'waiting for peer':
    case 'PIN required':
      return {
        wrap: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
        dot: 'bg-amber-500',
        pulse: true,
      };
    case 'connecting':
      return {
        wrap: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
        dot: 'bg-sky-500',
        pulse: true,
      };
    case 'failed':
      return {
        wrap: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
        dot: 'bg-rose-500',
        pulse: false,
      };
    default:
      return {
        wrap: 'bg-slate-500/15 text-slate-600 dark:text-slate-300 border-slate-500/30',
        dot: 'bg-slate-400',
        pulse: false,
      };
  }
});
</script>

<template>
  <span
    class="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold tracking-wide capitalize"
    :class="badgeStyle.wrap"
  >
    <span class="relative flex h-2 w-2">
      <span
        v-if="badgeStyle.pulse"
        class="absolute inline-flex h-full w-full animate-ping rounded-full opacity-75"
        :class="badgeStyle.dot"
      />
      <span class="relative inline-flex h-2 w-2 rounded-full" :class="badgeStyle.dot" />
    </span>
    {{ status }}
  </span>
</template>
