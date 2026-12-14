<script setup lang="ts">
import { computed, ref } from 'vue';
import { extractUrlsFromText, type PeerInfo } from '@sharing/shared';
import { ClipboardPaste, FileUp, Link2, Send, UploadCloud } from 'lucide-vue-next';

const props = defineProps<{
  peers: PeerInfo[];
  disabled: boolean;
}>();

const emit = defineEmits<{
  sendText: [text: string, targetPeerId: string];
  sendFiles: [files: FileList | File[], targetPeerId: string];
}>();

const draft = ref('');
const targetPeerId = ref('*');
const isDragging = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);
const pasteError = ref<string | null>(null);

const detectedLinks = computed(() => extractUrlsFromText(draft.value));

function handleSendText() {
  if (!draft.value.trim() || props.disabled) return;
  emit('sendText', draft.value, targetPeerId.value);
  draft.value = '';
}

function handleKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    handleSendText();
  }
}

function handleFileSelect(e: Event) {
  const input = e.target as HTMLInputElement;
  if (input.files && input.files.length > 0) {
    emit('sendFiles', input.files, targetPeerId.value);
    input.value = '';
  }
}

function handleDrop(e: DragEvent) {
  isDragging.value = false;
  if (props.disabled) return;
  if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
    emit('sendFiles', e.dataTransfer.files, targetPeerId.value);
  }
}

function handlePaste(e: ClipboardEvent) {
  if (props.disabled) return;
  const items = e.clipboardData?.files;
  if (items && items.length > 0) {
    e.preventDefault();
    emit('sendFiles', items, targetPeerId.value);
  }
}

async function pasteFromClipboard() {
  pasteError.value = null;
  if (!navigator.clipboard?.readText) {
    pasteError.value = 'Use Ctrl+V / long-press Paste in the box above.';
    return;
  }
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      draft.value = draft.value ? `${draft.value}\n${text}` : text;
    }
  } catch {
    pasteError.value = 'Clipboard read blocked by browser; paste directly in the text box.';
  }
}
</script>

<template>
  <div
    class="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition dark:border-slate-800 dark:bg-slate-900/70"
    :class="isDragging ? 'border-indigo-500 ring-2 ring-indigo-500/30' : ''"
    @dragover.prevent="isDragging = true"
    @dragleave.prevent="isDragging = false"
    @drop.prevent="handleDrop"
  >
    <!-- Header + Recipient Selector -->
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400">
        Share Data & Files
      </span>
      <div v-if="peers.length > 1" class="flex items-center gap-2 text-xs">
        <span class="text-slate-500 dark:text-slate-400">To:</span>
        <select
          v-model="targetPeerId"
          class="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
        >
          <option value="*">All peers ({{ peers.length }})</option>
          <option v-for="p in peers" :key="p.peerId" :value="p.peerId">
            {{ p.name }}
          </option>
        </select>
      </div>
    </div>

    <!-- Drop Zone -->
    <button
      type="button"
      :disabled="disabled"
      class="flex w-full flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed px-4 py-5 text-center transition disabled:cursor-not-allowed disabled:opacity-50"
      :class="
        isDragging
          ? 'border-indigo-500 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300'
          : 'border-slate-300 bg-slate-50/60 text-slate-600 hover:border-indigo-400 hover:bg-indigo-500/5 dark:border-slate-700 dark:bg-slate-800/40 dark:text-slate-300'
      "
      @click="fileInput?.click()"
    >
      <UploadCloud class="h-7 w-7 text-indigo-500" />
      <span class="text-sm font-semibold">
        Drop files here or <span class="text-indigo-600 dark:text-indigo-400">browse device</span>
      </span>
      <span class="text-[11px] text-slate-500 dark:text-slate-400">
        Streamed in 32 KB chunks with SHA-256 verification · Zero server disk storage
      </span>
    </button>
    <input
      ref="fileInput"
      type="file"
      multiple
      class="hidden"
      @change="handleFileSelect"
    />

    <!-- Text / Link Composer -->
    <div class="mt-3 space-y-2">
      <div class="relative">
        <textarea
          v-model="draft"
          :disabled="disabled"
          rows="2"
          placeholder="Type a message or paste a link (example.com works too)..."
          class="w-full resize-none rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 pr-24 text-sm text-slate-900 placeholder-slate-400 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800/80 dark:text-white"
          @keydown="handleKeydown"
          @paste="handlePaste"
        />
        <span
          v-if="detectedLinks.length"
          class="absolute top-2.5 right-2.5 inline-flex items-center gap-1 rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold text-indigo-600 dark:text-indigo-300"
        >
          <Link2 class="h-3 w-3" />
          {{ detectedLinks.length === 1 ? 'Link' : `${detectedLinks.length} Links` }}
        </span>
      </div>

      <!-- Detected link preview chips (rendered as attachments in the feed) -->
      <div v-if="detectedLinks.length" class="flex flex-wrap items-center gap-1.5">
        <span
          class="inline-flex items-center gap-1 rounded-full bg-indigo-500/10 px-2 py-0.5 text-[10px] font-semibold text-indigo-600 dark:text-indigo-300"
        >
          <Link2 class="h-3 w-3" />
          {{ detectedLinks.length }} link{{ detectedLinks.length === 1 ? '' : 's' }} detected
        </span>
        <span
          v-for="l in detectedLinks.slice(0, 4)"
          :key="l.url"
          class="max-w-[180px] truncate rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300"
          :title="l.url"
        >
          {{ l.host || l.url }}
        </span>
        <span v-if="detectedLinks.length > 4" class="text-[10px] text-slate-400">
          +{{ detectedLinks.length - 4 }} more
        </span>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <button
            type="button"
            :disabled="disabled"
            class="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            @click="pasteFromClipboard"
          >
            <ClipboardPaste class="h-3.5 w-3.5" />
            Paste
          </button>
          <button
            type="button"
            :disabled="disabled"
            class="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            @click="fileInput?.click()"
          >
            <FileUp class="h-3.5 w-3.5" />
            Add File
          </button>
        </div>

        <button
          type="button"
          :disabled="disabled || !draft.trim()"
          class="inline-flex min-h-10 items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
          @click="handleSendText"
        >
          <Send class="h-3.5 w-3.5" />
          Send
        </button>
      </div>

      <p v-if="pasteError" class="text-[11px] text-amber-600 dark:text-amber-400">
        {{ pasteError }}
      </p>
    </div>
  </div>
</template>
