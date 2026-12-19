<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import QRCode from 'qrcode';
import { Check, Copy, Hand, Maximize2, QrCode, X } from 'lucide-vue-next';
import { copyTextWithFallback } from '../utils/device';

const props = defineProps<{
  roomCode: string;
  shareUrl: string;
  hasPin: boolean;
  isHost?: boolean;
  pairingActive?: boolean;
}>();

const emit = defineEmits<{
  (e: 'start-pairing'): void;
  (e: 'stop-pairing'): void;
}>();

const holdingPair = ref(false);
let holdTimer: ReturnType<typeof setTimeout> | null = null;

function startHoldPair(e: Event): void {
  e.preventDefault();
  if (holdingPair.value) return;
  holdingPair.value = true;
  holdTimer = setTimeout(() => {
    holdTimer = null;
    if (holdingPair.value) emit('start-pairing');
  }, 200);
}

function stopHoldPair(): void {
  if (holdTimer) {
    clearTimeout(holdTimer);
    holdTimer = null;
  }
  if (!holdingPair.value) return;
  holdingPair.value = false;
  emit('stop-pairing');
}

onMounted(() => {
  window.addEventListener('pointerup', stopHoldPair);
  window.addEventListener('pointercancel', stopHoldPair);
  window.addEventListener('blur', stopHoldPair);
});

onBeforeUnmount(() => {
  stopHoldPair();
  window.removeEventListener('pointerup', stopHoldPair);
  window.removeEventListener('pointercancel', stopHoldPair);
  window.removeEventListener('blur', stopHoldPair);
});

const qrDataUrl = ref('');
const copiedCode = ref(false);
const copiedUrl = ref(false);
const showModal = ref(false);

watch(
  () => props.shareUrl,
  async (url) => {
    if (!url) {
      qrDataUrl.value = '';
      return;
    }
    try {
      qrDataUrl.value = await QRCode.toDataURL(url, {
        width: 240,
        margin: 2,
        color: {
          dark: '#0f172a',
          light: '#ffffff',
        },
      });
    } catch {
      qrDataUrl.value = '';
    }
  },
  { immediate: true },
);

async function copyCode() {
  if (await copyTextWithFallback(props.roomCode)) {
    copiedCode.value = true;
    setTimeout(() => (copiedCode.value = false), 1800);
  }
}

async function copyLink() {
  if (await copyTextWithFallback(props.shareUrl)) {
    copiedUrl.value = true;
    setTimeout(() => (copiedUrl.value = false), 1800);
  }
}
</script>

<template>
  <div
    class="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/70"
  >
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-2 text-xs font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400">
        <QrCode class="h-4 w-4 text-indigo-500" />
        Pair Device
      </div>
      <span
        v-if="hasPin"
        class="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300"
      >
        PIN Protected
      </span>
      <span
        v-else
        class="rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
      >
        Open Link
      </span>
    </div>

    <div class="mt-3 flex flex-col items-center gap-3 sm:flex-row sm:items-stretch">
      <button
        v-if="qrDataUrl"
        type="button"
        class="group relative shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-white p-2 shadow-xs transition hover:border-indigo-400 dark:border-slate-700"
        title="Enlarge QR code"
        @click="showModal = true"
      >
        <img :src="qrDataUrl" alt="Room QR Code" class="h-28 w-28 rounded-lg" />
        <span
          class="absolute right-1.5 bottom-1.5 rounded-md bg-slate-900/75 p-1 text-white opacity-80 transition group-hover:opacity-100"
        >
          <Maximize2 class="h-3.5 w-3.5" />
        </span>
      </button>

      <div class="flex min-w-0 flex-1 flex-col justify-between gap-2.5 w-full">
        <div>
          <p class="text-xs text-slate-500 dark:text-slate-400">Room Code</p>
          <div class="mt-1 flex items-center justify-between gap-2 rounded-xl bg-slate-100 px-3 py-2 dark:bg-slate-800/80">
            <span class="font-mono text-xl font-bold tracking-[0.2em] text-slate-900 dark:text-white">
              {{ roomCode }}
            </span>
            <button
              type="button"
              class="inline-flex min-h-8 items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-medium text-slate-700 shadow-xs transition hover:bg-slate-50 dark:bg-slate-700 dark:text-slate-200 dark:hover:bg-slate-600"
              @click="copyCode"
            >
              <Check v-if="copiedCode" class="h-3.5 w-3.5 text-emerald-500" />
              <Copy v-else class="h-3.5 w-3.5" />
              {{ copiedCode ? 'Copied' : 'Copy' }}
            </button>
          </div>
        </div>

        <button
          type="button"
          class="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-500/20 dark:text-indigo-300"
          @click="copyLink"
        >
          <Check v-if="copiedUrl" class="h-4 w-4 text-emerald-500" />
          <Copy v-else class="h-4 w-4" />
          {{ copiedUrl ? 'Invite Link Copied!' : 'Copy Invite Link' }}
        </button>

        <button
          v-if="isHost"
          type="button"
          class="inline-flex min-h-10 w-full touch-none items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition select-none"
          :class="
            pairingActive || holdingPair
              ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
          "
          aria-label="Hold to Pair"
          @pointerdown="startHoldPair"
          @contextmenu.prevent
        >
          <Hand class="h-4 w-4" />
          {{ pairingActive ? 'Waiting for joiner…' : 'Hold to Pair' }}
        </button>
      </div>
    </div>

    <!-- Enlarged QR Modal for easy mobile scanning -->
    <div
      v-if="showModal"
      class="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
      @click.self="showModal = false"
    >
      <div
        class="w-full max-w-xs rounded-3xl border border-slate-200 bg-white p-6 text-center shadow-2xl dark:border-slate-700 dark:bg-slate-900"
      >
        <div class="flex items-center justify-between">
          <span class="text-sm font-semibold text-slate-900 dark:text-white">Scan to Join Room</span>
          <button
            type="button"
            class="rounded-full p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            @click="showModal = false"
          >
            <X class="h-4 w-4" />
          </button>
        </div>
        <div class="mt-4 inline-block rounded-2xl bg-white p-3 shadow-inner">
          <img :src="qrDataUrl" alt="Large Room QR Code" class="h-56 w-56" />
        </div>
        <p class="mt-3 font-mono text-2xl font-bold tracking-[0.22em] text-slate-900 dark:text-white">
          {{ roomCode }}
        </p>
        <p class="mt-1 text-xs text-slate-500 dark:text-slate-400">
          {{ hasPin ? 'Joining device will be prompted for the room PIN.' : 'No PIN required.' }}
        </p>
      </div>
    </div>
  </div>
</template>
