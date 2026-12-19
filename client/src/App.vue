<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { TransportMode } from '@sharing/shared';
import {
  Clock,
  Hand,
  HardDrive,
  Laptop,
  Lock,
  LogOut,
  Moon,
  Power,
  Radio,
  Shield,
  Smartphone,
  Sun,
  Users,
  Wifi,
  Zap,
} from 'lucide-vue-next';
import FeedItemCard from './components/FeedItemCard.vue';
import PinPromptModal from './components/PinPromptModal.vue';
import QrCodeCard from './components/QrCodeCard.vue';
import ShareComposer from './components/ShareComposer.vue';
import StatusBadge from './components/StatusBadge.vue';
import TransportSwitcher from './components/TransportSwitcher.vue';
import { useSharingRoom } from './composables/useSharingRoom';
import { formatCountdown, isMobileDevice } from './utils/device';

const {
  storageCaps,
  peerName,
  room,
  remotePeers,
  isCreator,
  lastError,
  diagnosticNote,
  pinPrompt,
  preferDirectDiskStream,
  autoDownloadOnComplete,
  rtcStates,
  feed,
  remainingTtlSec,
  hasActiveTransfers,
  connectionStatus,
  shareUrl,
  createRoom,
  joinRoom,
  leaveRoom,
  closeRoom,
  switchTransport,
  pairingActive,
  startPairing,
  stopPairing,
  retryWebRtc,
  sendTextOrLink,
  sendFiles,
  acceptIncomingFile,
  rejectIncomingFile,
  cancelTransfer,
  retryTransfer,
} = useSharingRoom();

const isDark = ref(true);
const setupTransport = ref<TransportMode>('webrtc');
const enablePin = ref(false);
const setupPin = ref('');
const joinCode = ref('');
const joinPin = ref('');
const mobile = isMobileDevice();

const hasFailedPeer = computed(() =>
  remotePeers.value.some((p) => rtcStates[p.peerId] === 'failed'),
);

const canSendData = computed(() => {
  if (!room.value || remotePeers.value.length === 0) return false;
  if (room.value.transportMode === 'websocket') {
    return connectionStatus.value === 'connected WS';
  }
  return remotePeers.value.some((p) => rtcStates[p.peerId] === 'connected');
});

function toggleTheme() {
  isDark.value = !isDark.value;
  document.documentElement.classList.toggle('dark', isDark.value);
}

async function handleCreateRoom() {
  await createRoom({
    transportMode: setupTransport.value,
    pin: enablePin.value ? setupPin.value : undefined,
  });
}

async function handleJoinRoom() {
  await joinRoom(joinCode.value, joinPin.value || undefined);
}

async function handlePinSubmit(pin: string) {
  await joinRoom(pinPrompt.roomCode, pin);
}

function cancelPinPrompt() {
  pinPrompt.required = false;
  pinPrompt.roomCode = '';
}

const holdingToJoin = ref(false);
let joinHoldTimer: ReturnType<typeof setTimeout> | null = null;

function startJoinHold(e: Event): void {
  e.preventDefault();
  if (holdingToJoin.value) return;
  holdingToJoin.value = true;
  joinHoldTimer = setTimeout(() => {
    joinHoldTimer = null;
    if (holdingToJoin.value) void startPairing('joiner');
  }, 200);
}

function stopJoinHold(): void {
  if (joinHoldTimer) {
    clearTimeout(joinHoldTimer);
    joinHoldTimer = null;
  }
  if (!holdingToJoin.value) return;
  holdingToJoin.value = false;
  stopPairing();
}

onMounted(() => {
  window.addEventListener('pointerup', stopJoinHold);
  window.addEventListener('pointercancel', stopJoinHold);
  window.addEventListener('blur', stopJoinHold);
});

onBeforeUnmount(() => {
  stopJoinHold();
  window.removeEventListener('pointerup', stopJoinHold);
  window.removeEventListener('pointercancel', stopJoinHold);
  window.removeEventListener('blur', stopJoinHold);
});

function goHome() {
  if (room.value) {
    leaveRoom();
  }
  cancelPinPrompt();
  joinCode.value = '';
  joinPin.value = '';
  lastError.value = null;
  if (typeof window !== 'undefined') {
    const url = new URL(window.location.href);
    if (url.searchParams.has('room')) {
      url.searchParams.delete('room');
      window.history.replaceState({}, '', url.toString());
    }
  }
}

onMounted(() => {
  document.documentElement.classList.toggle('dark', isDark.value);
  const params = new URLSearchParams(window.location.search);
  const codeFromUrl = params.get('room');
  if (codeFromUrl) {
    joinCode.value = codeFromUrl.toUpperCase();
    void joinRoom(codeFromUrl);
  }
});
</script>

<template>
  <div
    class="min-h-screen w-full overflow-x-clip bg-slate-50 text-slate-900 transition-colors dark:bg-slate-950 dark:text-slate-100"
  >
    <!-- Subtle radial ambient gradient -->
    <div
      class="pointer-events-none fixed inset-x-0 top-0 -z-10 h-96 bg-gradient-to-b from-indigo-500/10 via-transparent to-transparent dark:from-indigo-500/15"
    />

    <!-- Top Navigation Bar -->
    <header
      class="sticky top-0 z-30 w-full border-b border-slate-200/80 bg-white/80 backdrop-blur-md dark:border-slate-800/80 dark:bg-slate-950/80"
    >
      <div class="mx-auto flex w-full max-w-6xl items-center justify-between gap-2 px-4 py-3">
        <a
          href="/"
          class="group flex min-w-0 items-center gap-2.5 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          title="Back to home"
          @click.prevent="goHome"
        >
          <div
            class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-emerald-500 text-white shadow-sm transition group-hover:scale-105"
          >
            <Zap class="h-5 w-5" />
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="text-base font-bold tracking-tight transition group-hover:text-indigo-600 dark:group-hover:text-indigo-400">
                BeamDrop
              </span>
              <span
                class="hidden rounded-full bg-slate-200/70 px-2 py-0.5 text-[10px] font-semibold text-slate-600 sm:inline-block dark:bg-slate-800 dark:text-slate-300"
              >
                Zero Server Storage
              </span>
            </div>
            <p class="hidden text-[11px] text-slate-500 sm:block dark:text-slate-400">
              Ephemeral P2P WebRTC &amp; Live WebSocket Sharing
            </p>
          </div>
        </a>

        <div class="flex items-center gap-2">
          <StatusBadge v-if="room" :status="connectionStatus" />

          <div
            v-if="room"
            class="hidden items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-3 py-1 font-mono text-xs font-medium text-slate-700 sm:flex dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
            title="Room inactivity expiry countdown"
          >
            <Clock class="h-3.5 w-3.5 text-slate-400" />
            {{ formatCountdown(remainingTtlSec) }}
          </div>

          <button
            type="button"
            class="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            :title="isDark ? 'Switch to light theme' : 'Switch to dark theme'"
            @click="toggleTheme"
          >
            <Sun v-if="isDark" class="h-4 w-4" />
            <Moon v-else class="h-4 w-4" />
          </button>

          <button
            v-if="room"
            type="button"
            class="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            @click="leaveRoom"
          >
            <LogOut class="h-3.5 w-3.5" />
            <span class="hidden sm:inline">Leave</span>
          </button>

          <button
            v-if="room && isCreator"
            type="button"
            class="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-rose-500"
            @click="closeRoom"
          >
            <Power class="h-3.5 w-3.5" />
            <span class="hidden sm:inline">End Room</span>
          </button>
        </div>
      </div>
    </header>

    <main class="mx-auto w-full max-w-6xl px-4 py-6">
      <!-- Global Error Banner -->
      <div
        v-if="lastError"
        class="mb-5 flex items-center justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300"
      >
        <span>{{ lastError }}</span>
        <button
          type="button"
          class="text-xs font-semibold underline underline-offset-2"
          @click="lastError = null"
        >
          Dismiss
        </button>
      </div>

      <!-- LOBBY VIEW -->
      <template v-if="!room">
        <div class="mx-auto max-w-4xl space-y-6">
          <!-- Hero Intro -->
          <div class="text-center">
            <h1 class="text-3xl font-extrabold tracking-tight sm:text-4xl">
              Share files, links &amp; text
              <span class="bg-gradient-to-r from-indigo-500 to-emerald-400 bg-clip-text text-transparent">
                directly in your browser
              </span>
            </h1>
            <p class="mx-auto mt-2.5 max-w-2xl text-sm text-slate-600 dark:text-slate-400">
              No installs, no accounts, no disk or database retention. Pair desktop and mobile devices in seconds with a room code, optional PIN, or QR scan.
            </p>
          </div>

          <!-- Device Identity Bar -->
          <div
            class="mx-auto flex max-w-md items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3 shadow-xs dark:border-slate-800 dark:bg-slate-900/70"
          >
            <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-500">
              <Smartphone v-if="mobile" class="h-4 w-4" />
              <Laptop v-else class="h-4 w-4" />
            </div>
            <div class="min-w-0 flex-1">
              <label class="block text-[11px] font-semibold text-slate-500 uppercase dark:text-slate-400">
                Your Device Name
              </label>
              <input
                v-model="peerName"
                type="text"
                maxlength="32"
                placeholder="e.g. MacBook · Chrome"
                class="w-full bg-transparent text-sm font-semibold text-slate-900 outline-none dark:text-white"
              />
            </div>
          </div>

          <!-- Create / Join Grid -->
          <div class="grid grid-cols-1 gap-5 md:grid-cols-2">
            <!-- Create Live Room -->
            <section
              class="flex min-w-0 flex-col justify-between rounded-3xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900/70"
            >
              <div class="space-y-5">
                <div>
                  <span
                    class="inline-flex items-center gap-1.5 rounded-full bg-indigo-500/15 px-3 py-1 text-xs font-semibold text-indigo-600 dark:text-indigo-300"
                  >
                    <Wifi class="h-3.5 w-3.5" />
                    Host Session
                  </span>
                  <h2 class="mt-2.5 text-xl font-bold">Create a Live Room</h2>
                  <p class="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Generates a short-lived code, invite link, and scannable QR code.
                  </p>
                </div>

                <!-- Transport Selector -->
                <div>
                  <label class="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Initial Transport Mode
                  </label>
                  <div class="mt-2 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      class="flex flex-col items-start rounded-xl border p-3 text-left transition"
                      :class="
                        setupTransport === 'webrtc'
                          ? 'border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700'
                      "
                      @click="setupTransport = 'webrtc'"
                    >
                      <span class="flex items-center gap-1.5 text-xs font-bold">
                        <Zap class="h-3.5 w-3.5" />
                        WebRTC P2P
                      </span>
                      <span class="mt-1 text-[11px] opacity-80">Direct DTLS + STUN</span>
                    </button>

                    <button
                      type="button"
                      class="flex flex-col items-start rounded-xl border p-3 text-left transition"
                      :class="
                        setupTransport === 'websocket'
                          ? 'border-indigo-500 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                          : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700'
                      "
                      @click="setupTransport = 'websocket'"
                    >
                      <span class="flex items-center gap-1.5 text-xs font-bold">
                        <Radio class="h-3.5 w-3.5" />
                        WebSocket
                      </span>
                      <span class="mt-1 text-[11px] opacity-80">Ephemeral Socket Stream</span>
                    </button>
                  </div>
                </div>

                <!-- Optional PIN -->
                <div class="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-800/50">
                  <label class="flex cursor-pointer items-center justify-between gap-3">
                    <span class="flex items-center gap-2 text-xs font-semibold">
                      <Lock class="h-3.5 w-3.5 text-amber-500" />
                      Require Room PIN (Optional)
                    </span>
                    <input
                      v-model="enablePin"
                      type="checkbox"
                      class="h-4 w-4 rounded accent-indigo-600"
                    />
                  </label>
                  <input
                    v-if="enablePin"
                    v-model="setupPin"
                    type="text"
                    maxlength="8"
                    placeholder="4–8 chars (e.g. 4829)"
                    class="mt-3 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 font-mono text-sm tracking-widest outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900"
                  />
                </div>
              </div>

              <button
                type="button"
                class="mt-6 min-h-12 w-full rounded-2xl bg-indigo-600 px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-indigo-500 active:scale-[0.99]"
                @click="handleCreateRoom"
              >
                Create Live Room
              </button>
            </section>

            <!-- Join Live Room -->
            <section
              class="flex min-w-0 flex-col justify-between rounded-3xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900/70"
            >
              <form class="flex h-full flex-col justify-between" @submit.prevent="handleJoinRoom">
                <div class="space-y-5">
                  <div>
                    <span
                      class="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300"
                    >
                      <Users class="h-3.5 w-3.5" />
                      Pair Device
                    </span>
                    <h2 class="mt-2.5 text-xl font-bold">Join an Existing Room</h2>
                    <p class="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Enter the 4-digit code or scan the host's QR code with your phone camera.
                    </p>
                  </div>

                  <div>
                    <label class="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                      Room Code
                    </label>
                    <input
                      v-model="joinCode"
                      type="text"
                      inputmode="numeric"
                      pattern="[0-9]*"
                      maxlength="4"
                      placeholder="4829"
                      class="mt-1.5 w-full rounded-xl border border-slate-300 bg-slate-50 px-4 py-3 text-center font-mono text-xl font-bold tracking-[0.25em] outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 dark:border-slate-700 dark:bg-slate-800"
                    />
                  </div>

                  <div>
                    <label class="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                      PIN (only if host set one)
                    </label>
                    <input
                      v-model="joinPin"
                      type="password"
                      maxlength="8"
                      placeholder="Optional"
                      class="mt-1.5 w-full rounded-xl border border-slate-300 bg-slate-50 px-4 py-2.5 font-mono text-sm tracking-widest outline-none focus:border-emerald-500 dark:border-slate-700 dark:bg-slate-800"
                    />
                  </div>
                </div>

                <div class="mt-6 space-y-3">
                  <button
                    type="button"
                    class="inline-flex min-h-11 w-full touch-none items-center justify-center gap-2 rounded-2xl border px-5 py-2.5 text-sm font-semibold transition select-none"
                    :class="
                      pairingActive || holdingToJoin
                        ? 'border-indigo-500 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
                    "
                    aria-label="Hold to Pair with host"
                    @pointerdown="startJoinHold"
                    @contextmenu.prevent
                  >
                    <Hand class="h-4 w-4" />
                    {{ pairingActive ? 'Searching for host…' : 'Hold to Pair with Host' }}
                  </button>
                  <p class="text-center text-[11px] text-slate-500 dark:text-slate-400">
                    Hold this button while the host holds theirs to join automatically.
                  </p>

                  <button
                    type="submit"
                    :disabled="!joinCode.trim()"
                    class="min-h-12 w-full rounded-2xl bg-emerald-600 px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Join Room
                  </button>
                </div>
              </form>
            </section>
          </div>

          <!-- Architecture Trust Strip -->
          <div
            class="grid gap-3 rounded-2xl border border-slate-200 bg-white/70 p-4 text-xs text-slate-600 sm:grid-cols-3 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-400"
          >
            <div class="flex items-center gap-2.5">
              <Shield class="h-4 w-4 shrink-0 text-emerald-500" />
              <span>DTLS/TLS encrypted · No server disk or DB storage</span>
            </div>
            <div class="flex items-center gap-2.5">
              <HardDrive class="h-4 w-4 shrink-0 text-indigo-500" />
              <span>Low-RAM streaming via File System Access &amp; OPFS</span>
            </div>
            <div class="flex items-center gap-2.5">
              <Clock class="h-4 w-4 shrink-0 text-amber-500" />
              <span>15-min ephemeral TTL · Auto-wipes when peers leave</span>
            </div>
          </div>
        </div>
      </template>

      <!-- ACTIVE ROOM VIEW -->
      <template v-else>
        <!-- Mobile Keep-Tab-Active Warning during transfers -->
        <div
          v-if="hasActiveTransfers"
          class="mb-4 flex items-center gap-2.5 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs font-medium text-amber-800 dark:text-amber-200"
        >
          <Smartphone class="h-4 w-4 shrink-0 text-amber-500" />
          <span>
            Transfer in progress — keep this browser tab open and your screen awake until SHA-256 verification completes.
          </span>
        </div>

        <div class="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <!-- Left Sidebar: Pairing, Transport, Peers & Storage -->
          <aside class="min-w-0 space-y-4 lg:col-span-4">
            <QrCodeCard
              :room-code="room.roomCode"
              :share-url="shareUrl"
              :has-pin="room.hasPin"
              :is-host="isCreator"
              :pairing-active="pairingActive"
              @start-pairing="startPairing('host')"
              @stop-pairing="stopPairing()"
            />

            <TransportSwitcher
              :mode="room.transportMode"
              :diagnostic-note="diagnosticNote"
              :has-failed-peer="hasFailedPeer"
              @switch-mode="switchTransport"
              @retry-web-rtc="retryWebRtc()"
            />

            <!-- Connected Peers Card -->
            <div
              class="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/70"
            >
              <div class="flex items-center justify-between">
                <span class="text-xs font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400">
                  Devices in Room ({{ room.peers.length }}/4)
                </span>
                <span class="font-mono text-[11px] text-slate-400 sm:hidden">
                  TTL {{ formatCountdown(remainingTtlSec) }}
                </span>
              </div>

              <ul class="mt-3 space-y-2">
                <li
                  v-for="p in room.peers"
                  :key="p.peerId"
                  class="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs dark:bg-slate-800/70"
                >
                  <div class="min-w-0">
                    <p class="truncate font-semibold text-slate-900 dark:text-white">
                      {{ p.name }}
                      <span
                        v-if="p.peerId === room.selfPeerId"
                        class="ml-1 text-[10px] font-normal text-indigo-500"
                      >
                        (You)
                      </span>
                    </p>
                    <p class="text-[10px] text-slate-500 dark:text-slate-400">
                      {{ p.isCreator ? 'Host' : 'Participant' }}
                    </p>
                  </div>

                  <template v-if="p.peerId !== room.selfPeerId">
                    <span
                      v-if="room.transportMode === 'websocket'"
                      class="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold text-indigo-600 dark:text-indigo-300"
                    >
                      WS Ready
                    </span>
                    <span
                      v-else
                      class="rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize"
                      :class="{
                        'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300':
                          rtcStates[p.peerId] === 'connected',
                        'bg-sky-500/15 text-sky-700 dark:text-sky-300':
                          !rtcStates[p.peerId] || rtcStates[p.peerId] === 'connecting',
                        'bg-rose-500/15 text-rose-700 dark:text-rose-300':
                          rtcStates[p.peerId] === 'failed' ||
                          rtcStates[p.peerId] === 'disconnected',
                      }"
                    >
                      {{ rtcStates[p.peerId] || 'connecting' }}
                    </span>
                  </template>
                </li>
              </ul>

              <p
                v-if="remotePeers.length === 0"
                class="mt-3 text-center text-xs text-slate-500 dark:text-slate-400"
              >
                Waiting for another device to scan the QR code or enter <span class="font-mono font-semibold">{{ room.roomCode }}</span>...
              </p>
            </div>

            <!-- Receiver Storage Pipeline Settings -->
            <div
              class="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/70"
            >
              <div class="flex items-center gap-2 text-xs font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400">
                <HardDrive class="h-4 w-4 text-indigo-500" />
                Receiver Storage Pipeline
              </div>
              <p class="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
                Active auto-stage:
                <span class="font-mono font-semibold text-slate-700 dark:text-slate-200">
                  {{ storageCaps.supportsOPFS ? 'OPFS Virtual Stream' : 'Chunked Blob Fallback' }}
                </span>
              </p>

              <div class="mt-3 space-y-2.5 text-xs">
                <label
                  v-if="storageCaps.supportsFileSystemAccess"
                  class="flex cursor-pointer items-start justify-between gap-3 rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800/60"
                >
                  <div>
                    <span class="font-semibold text-slate-800 dark:text-slate-200">
                      Prompt Save Location (Direct Disk)
                    </span>
                    <p class="text-[10px] text-slate-500 dark:text-slate-400">
                      Choose destination file via File System Access API before chunks arrive.
                    </p>
                  </div>
                  <input
                    v-model="preferDirectDiskStream"
                    type="checkbox"
                    class="mt-0.5 h-4 w-4 rounded accent-indigo-600"
                  />
                </label>

                <label
                  class="flex cursor-pointer items-center justify-between gap-3 rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800/60"
                >
                  <span class="font-semibold text-slate-800 dark:text-slate-200">
                    Auto-download verified files
                  </span>
                  <input
                    v-model="autoDownloadOnComplete"
                    type="checkbox"
                    class="h-4 w-4 rounded accent-indigo-600"
                  />
                </label>
              </div>
            </div>
          </aside>

          <!-- Main Column: Composer & Live Feed -->
          <section class="min-w-0 space-y-4 lg:col-span-8">
            <ShareComposer
              :peers="remotePeers"
              :disabled="!canSendData"
              @send-text="sendTextOrLink"
              @send-files="sendFiles"
            />

            <div class="space-y-3">
              <div class="flex items-center justify-between">
                <h3 class="text-xs font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400">
                  Live Session Feed ({{ feed.length }})
                </h3>
              </div>

              <div
                v-if="feed.length === 0"
                class="rounded-2xl border border-dashed border-slate-300 bg-white/50 px-6 py-12 text-center dark:border-slate-800 dark:bg-slate-900/30"
              >
                <p class="text-sm font-semibold text-slate-700 dark:text-slate-300">
                  No shared items yet
                </p>
                <p class="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {{
                    canSendData
                      ? 'Drop files, paste screenshots, or send a link/text snippet above.'
                      : 'Once a peer connects, you can drop files, links, and text here.'
                  }}
                </p>
              </div>

              <FeedItemCard
                v-for="item in feed"
                :key="item.id"
                :item="item"
                :supports-file-system-access="storageCaps.supportsFileSystemAccess"
                @accept-file="acceptIncomingFile"
                @reject-file="rejectIncomingFile"
                @cancel-file="cancelTransfer"
                @retry-file="retryTransfer"
              />
            </div>
          </section>
        </div>
      </template>
    </main>

    <!-- PIN Modal -->
    <PinPromptModal
      v-if="pinPrompt.required"
      :room-code="pinPrompt.roomCode"
      :reason="pinPrompt.reason"
      :attempts-remaining="pinPrompt.attemptsRemaining"
      :retry-after-sec="pinPrompt.retryAfterSec"
      @submit="handlePinSubmit"
      @cancel="cancelPinPrompt"
    />
  </div>
</template>
