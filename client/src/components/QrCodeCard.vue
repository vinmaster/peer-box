<script setup lang="ts">
import { ref, watch } from 'vue';
import QRCode from 'qrcode';
import { Check, Copy, Maximize2, QrCode, X } from 'lucide-vue-next';
import { copyTextWithFallback } from '../utils/device';

const props = defineProps<{
  roomCode: string;
  shareUrl: string;
  hasPin: boolean;
}>();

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
