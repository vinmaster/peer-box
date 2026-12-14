<script setup lang="ts">
import type { TransportMode } from '@sharing/shared';
import { AlertTriangle, Radio, RefreshCw, Zap } from 'lucide-vue-next';

defineProps<{
  mode: TransportMode;
  diagnosticNote: string | null;
  hasFailedPeer: boolean;
}>();

const emit = defineEmits<{
  switchMode: [mode: TransportMode];
  retryWebRtc: [];
}>();
</script>

<template>
  <div
    class="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/70"
  >
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400">
        Transport Mode
      </span>
      <span
        class="rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
        :class="
          mode === 'webrtc'
            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
            : 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
        "
      >
        {{ mode === 'webrtc' ? 'WebRTC Direct P2P' : 'WebSocket Stream' }}
      </span>
    </div>

    <div class="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1 dark:bg-slate-800/80">
      <button
        type="button"
        class="flex min-h-11 flex-col items-center justify-center rounded-lg px-2 py-1.5 text-xs font-semibold transition"
        :class="
          mode === 'webrtc'
            ? 'bg-white text-emerald-700 shadow-xs dark:bg-slate-900 dark:text-emerald-300'
            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
        "
        @click="emit('switchMode', 'webrtc')"
      >
        <span class="flex items-center gap-1.5">
          <Zap class="h-3.5 w-3.5" />
          WebRTC
        </span>
        <span class="text-[10px] font-normal opacity-75">Direct P2P (STUN)</span>
      </button>

      <button
        type="button"
        class="flex min-h-11 flex-col items-center justify-center rounded-lg px-2 py-1.5 text-xs font-semibold transition"
        :class="
          mode === 'websocket'
            ? 'bg-white text-indigo-700 shadow-xs dark:bg-slate-900 dark:text-indigo-300'
            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
        "
        @click="emit('switchMode', 'websocket')"
      >
        <span class="flex items-center gap-1.5">
          <Radio class="h-3.5 w-3.5" />
          WebSocket
        </span>
        <span class="text-[10px] font-normal opacity-75">Ephemeral Stream</span>
      </button>
    </div>

    <p class="mt-2.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
      <template v-if="mode === 'webrtc'">
        Payloads travel directly peer-to-peer over DTLS (<code class="font-mono">RTCDataChannel</code>). Switching resets any active transfers.
      </template>
      <template v-else>
        Payloads stream transiently in memory over TLS WebSocket without disk or DB persistence. Ideal behind strict NATs/firewalls.
      </template>
    </p>

    <div
      v-if="mode === 'webrtc' && (diagnosticNote || hasFailedPeer)"
      class="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200"
    >
      <div class="flex items-start gap-2">
        <AlertTriangle class="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
        <div class="space-y-2">
          <p class="leading-snug">
            {{ diagnosticNote || 'Direct P2P connection failed (likely strict firewall or symmetric NAT without TURN).' }}
          </p>
          <div class="flex flex-wrap gap-2">
            <button
              type="button"
              class="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-indigo-500"
              @click="emit('switchMode', 'websocket')"
            >
              <Radio class="h-3.5 w-3.5" />
              Switch to WebSocket
            </button>
            <button
              type="button"
              class="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-white/60 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900 hover:bg-white dark:bg-slate-900/60 dark:text-amber-200"
              @click="emit('retryWebRtc')"
            >
              <RefreshCw class="h-3.5 w-3.5" />
              Retry P2P
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
