<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  HardDriveDownload,
  Link2,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-vue-next';
import type { FeedItem } from '../composables/useSharingRoom';
import { copyTextWithFallback, formatBytes, formatSpeed } from '../utils/device';
import { tokenizeTextWithUrls } from '@sharing/shared';

const props = defineProps<{
  item: FeedItem;
  supportsFileSystemAccess: boolean;
}>();

const emit = defineEmits<{
  acceptFile: [transferId: string, useDirectDisk: boolean];
  rejectFile: [transferId: string];
  cancelFile: [transferId: string];
  retryFile: [transferId: string];
}>();

// Tracks which copy button (message body or a specific link) recently copied,
// so the "Copied" confirmation is scoped to that button only.
const copiedKey = ref<string | null>(null);

const formattedTime = computed(() => {
  return new Date(props.item.timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
});

const filePercent = computed(() => {
  if (props.item.kind !== 'file') return 0;
  if (props.item.size === 0) return props.item.status === 'completed' ? 100 : 0;
  return Math.min(100, Math.round((props.item.bytesTransferred / props.item.size) * 100));
});

// Ordered plain-text / link segments so URLs inside the message body stay clickable
// (safe: only validated http/https URLs become anchors, never v-html).
const messageSegments = computed(() => {
  if (props.item.kind !== 'text') return [];
  return tokenizeTextWithUrls(props.item.text);
});

async function copyValue(key: string, val: string) {
  if (await copyTextWithFallback(val)) {
    copiedKey.value = key;
    setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = null;
    }, 1800);
  }
}
</script>

<template>
  <div
    class="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-xs transition dark:border-slate-800 dark:bg-slate-900/70"
  >
    <!-- Header row -->
    <div class="flex items-center justify-between gap-2 text-xs">
      <div class="flex min-w-0 items-center gap-2">
        <span
          class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold"
          :class="
            item.direction === 'sent'
              ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
              : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
          "
        >
          {{ item.direction === 'sent' ? 'Sent' : 'Received' }}
        </span>
        <span class="min-w-0 truncate font-medium text-slate-700 dark:text-slate-300">
          {{ item.kind === 'file' ? (item.direction === 'sent' ? `to ${item.peerName}` : `from ${item.peerName}`) : item.fromName }}
          <span
            v-if="item.kind !== 'file' && item.direction === 'sent'"
            class="ml-1 text-[10px] font-normal text-indigo-500"
          >
            (You)
          </span>
        </span>
      </div>
      <span class="shrink-0 text-slate-400">{{ formattedTime }}</span>
    </div>

    <!-- TEXT / LINK MESSAGE (plain text interpolation only, never v-html) -->
    <template v-if="item.kind === 'text'">
      <div class="mt-2.5 space-y-2.5">
        <!-- Message body (plain-text segments + clickable detected links) -->
        <div class="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
          <div
            class="min-w-0 max-w-full flex-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-xl bg-slate-50 p-3 font-sans text-sm text-slate-800 dark:bg-slate-800/70 dark:text-slate-100"
          >
            <template v-for="(seg, i) in messageSegments" :key="i">
              <a
                v-if="seg.type === 'link'"
                :href="seg.url"
                target="_blank"
                rel="noopener noreferrer"
                class="font-medium text-indigo-600 underline decoration-indigo-400/50 underline-offset-2 hover:decoration-indigo-500 dark:text-indigo-400"
              >{{ seg.text }}</a>
              <template v-else>{{ seg.text }}</template>
            </template>
          </div>
          <button
            type="button"
            class="inline-flex min-h-9 shrink-0 self-end items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-2xs transition hover:bg-slate-50 sm:self-start dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            @click="copyValue('message', item.text)"
          >
            <Check v-if="copiedKey === 'message'" class="h-3.5 w-3.5 text-emerald-500" />
            <Copy v-else class="h-3.5 w-3.5" />
            {{ copiedKey === 'message' ? 'Copied' : 'Copy' }}
          </button>
        </div>

        <!-- Link attachments (Discord-style embeds), one card per detected link -->
        <div v-if="item.links.length > 0" class="space-y-2">
          <div
            v-for="link in item.links"
            :key="link.url"
            class="group flex min-w-0 items-center gap-3 rounded-r-xl border-l-4 border-indigo-500/70 bg-slate-50 p-3 transition hover:bg-indigo-500/5 dark:bg-slate-800/70 dark:hover:bg-indigo-500/10"
          >
            <a
              :href="link.url"
              target="_blank"
              rel="noopener noreferrer"
              class="flex min-w-0 flex-1 items-center gap-3"
            >
              <span
                class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-500"
              >
                <Link2 class="h-4 w-4" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-indigo-600 underline-offset-2 group-hover:underline dark:text-indigo-400">
                  <span class="min-w-0 truncate">{{ link.host || link.url }}</span>
                  <ExternalLink class="h-3.5 w-3.5 shrink-0 opacity-70" />
                </span>
                <span class="block truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  {{ link.url }}
                </span>
              </span>
            </a>
            <button
              type="button"
              class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-700"
              :title="copiedKey === link.url ? 'Copied link' : 'Copy link'"
              @click="copyValue(link.url, link.url)"
            >
              <Check v-if="copiedKey === link.url" class="h-3.5 w-3.5 text-emerald-500" />
              <Copy v-else class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </template>

    <!-- FILE ITEM -->
    <template v-else>
      <div class="mt-2.5 space-y-3">
        <div class="flex flex-wrap items-start justify-between gap-2.5">
          <div class="flex min-w-0 flex-1 items-center gap-3">
            <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              <FileText class="h-5 w-5" />
            </div>
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-semibold text-slate-900 dark:text-white">
                {{ item.name }}
              </p>
              <div class="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span>{{ formatBytes(item.size) }}</span>
                <span v-if="item.status === 'transferring' && item.speedBps > 0">
                  · {{ formatSpeed(item.speedBps) }}
                </span>
                <span
                  v-if="item.storageMode"
                  class="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] uppercase dark:bg-slate-800"
                >
                  {{ item.storageMode === 'fs-access' ? 'Disk Stream' : item.storageMode.toUpperCase() }}
                </span>
              </div>
            </div>
          </div>

          <!-- Integrity / Status Pill -->
          <span
            v-if="item.integrity === 'verified'"
            class="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300"
          >
            <ShieldCheck class="h-3.5 w-3.5" />
            SHA-256 Verified
          </span>
          <span
            v-else-if="item.integrity === 'mismatch'"
            class="inline-flex shrink-0 items-center gap-1 rounded-full bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-700 dark:text-rose-300"
          >
            <ShieldAlert class="h-3.5 w-3.5" />
            Checksum Mismatch
          </span>
          <span
            v-else-if="item.status === 'verifying'"
            class="rounded-full bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300"
          >
            Verifying SHA-256...
          </span>
          <span
            v-else-if="item.status === 'cancelled' || item.status === 'rejected'"
            class="rounded-full bg-slate-500/15 px-2.5 py-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 capitalize"
          >
            {{ item.status }}
          </span>
          <span
            v-else-if="item.status === 'failed'"
            class="rounded-full bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-700 dark:text-rose-300"
          >
            Failed
          </span>
        </div>

        <!-- Progress Bar -->
        <div
          v-if="item.status === 'transferring' || item.status === 'verifying' || item.status === 'completed'"
          class="space-y-1"
        >
          <div class="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            <div
              class="h-full rounded-full transition-all duration-150"
              :class="item.status === 'completed' ? 'bg-emerald-500' : 'bg-indigo-500'"
              :style="{ width: `${filePercent}%` }"
            />
          </div>
          <div class="flex justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span>{{ formatBytes(item.bytesTransferred) }} / {{ formatBytes(item.size) }}</span>
            <span>{{ filePercent }}%</span>
          </div>
        </div>

        <p v-if="item.error" class="text-xs text-rose-600 dark:text-rose-400">
          {{ item.error }}
        </p>

        <!-- Action Controls -->
        <div class="flex flex-wrap items-center gap-2">
          <!-- Receiver awaiting manual accept (Direct Disk Stream mode) -->
          <template v-if="item.direction === 'received' && item.status === 'waiting_accept'">
            <button
              v-if="supportsFileSystemAccess"
              type="button"
              class="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
              @click="emit('acceptFile', item.transferId, true)"
            >
              <HardDriveDownload class="h-3.5 w-3.5" />
              Save to Disk & Receive
            </button>
            <button
              type="button"
              class="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              @click="emit('acceptFile', item.transferId, false)"
            >
              <Download class="h-3.5 w-3.5" />
              Stage in Browser
            </button>
            <button
              type="button"
              class="inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-500/10 dark:text-rose-400"
              @click="emit('rejectFile', item.transferId)"
            >
              <X class="h-3.5 w-3.5" />
              Decline
            </button>
          </template>

          <!-- Cancel active transfer -->
          <button
            v-if="item.status === 'transferring' || (item.direction === 'sent' && item.status === 'waiting_accept')"
            type="button"
            class="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-500/20 dark:text-rose-300"
            @click="emit('cancelFile', item.transferId)"
          >
            <X class="h-3.5 w-3.5" />
            Cancel
          </button>

          <!-- Retry failed/cancelled outbound transfer -->
          <button
            v-if="item.direction === 'sent' && (item.status === 'failed' || item.status === 'cancelled' || item.status === 'rejected')"
            type="button"
            class="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
            @click="emit('retryFile', item.transferId)"
          >
            <RotateCcw class="h-3.5 w-3.5" />
            Retry
          </button>

          <!-- Manual download button for completed OPFS/Blob files -->
          <a
            v-if="item.direction === 'received' && item.status === 'completed' && item.downloadUrl"
            :href="item.downloadUrl"
            :download="item.name"
            class="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            <Download class="h-3.5 w-3.5" />
            Download File
          </a>
          <span
            v-else-if="item.direction === 'received' && item.status === 'completed' && item.savedDirectly"
            class="text-xs font-medium text-emerald-600 dark:text-emerald-400"
          >
            Saved directly to chosen disk file
          </span>
        </div>
      </div>
    </template>
  </div>
</template>
