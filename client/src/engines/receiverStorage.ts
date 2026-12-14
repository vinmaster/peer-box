import { sanitizeFilename } from '@sharing/shared';

export type StoragePipelineMode = 'fs-access' | 'opfs' | 'blob';

export interface StorageCapabilities {
  supportsFileSystemAccess: boolean;
  supportsOPFS: boolean;
  defaultAutoMode: 'opfs' | 'blob';
}

export interface FinalizedFileResult {
  savedDirectly: boolean;
  downloadUrl?: string;
  file?: File;
}

export interface IncomingFileWriter {
  readonly mode: StoragePipelineMode;
  writeChunk(chunk: Uint8Array): Promise<void>;
  finalize(): Promise<FinalizedFileResult>;
  abort(): Promise<void>;
  cleanup(): Promise<void>;
}

interface SaveFilePickerWindow extends Window {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
  }) => Promise<FileSystemFileHandle>;
}

export function detectStorageCapabilities(): StorageCapabilities {
  const win = typeof window !== 'undefined' ? (window as SaveFilePickerWindow) : undefined;
  const supportsFileSystemAccess = Boolean(win && typeof win.showSaveFilePicker === 'function');
  const supportsOPFS =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.storage && typeof navigator.storage.getDirectory === 'function');

  return {
    supportsFileSystemAccess,
    supportsOPFS,
    defaultAutoMode: supportsOPFS ? 'opfs' : 'blob',
  };
}

/**
 * Tier 1: Direct Disk Stream via File System Access API (requires user gesture).
 */
export async function createFileSystemAccessWriter(
  rawFilename: string,
): Promise<IncomingFileWriter> {
  const win = window as SaveFilePickerWindow;
  if (!win.showSaveFilePicker) {
    throw new Error('File System Access API is not supported in this browser.');
  }

  const safeName = sanitizeFilename(rawFilename);
  const fileHandle = await win.showSaveFilePicker({ suggestedName: safeName });
  const writable = await fileHandle.createWritable();
  let closed = false;

  return {
    mode: 'fs-access',
    async writeChunk(chunk: Uint8Array) {
      await writable.write(new Uint8Array(chunk));
    },
    async finalize() {
      if (!closed) {
        closed = true;
        await writable.close();
      }
      return { savedDirectly: true };
    },
    async abort() {
      if (!closed) {
        closed = true;
        await writable.abort().catch(() => undefined);
      }
    },
    async cleanup() {
      // User owns the chosen file on disk
    },
  };
}

/**
 * Tier 2: Origin Private File System (OPFS) temporary virtual file handle.
 * Streams chunks out of JS heap RAM into browser-managed origin storage.
 */
export async function createOpfsWriter(
  transferId: string,
  rawFilename: string,
  mimeType: string,
): Promise<IncomingFileWriter> {
  if (!navigator.storage?.getDirectory) {
    throw new Error('OPFS is not supported in this browser.');
  }

  const safeName = sanitizeFilename(rawFilename);
  const root = await navigator.storage.getDirectory();
  const tempDir = await root.getDirectoryHandle('beamdrop-staging', { create: true });
  const tempKey = `${transferId.replace(/[^a-zA-Z0-9_-]/g, '')}_${safeName}`;
  const handle = await tempDir.getFileHandle(tempKey, { create: true });
  const writable = await handle.createWritable();
  let closed = false;
  let objectUrl: string | undefined;

  return {
    mode: 'opfs',
    async writeChunk(chunk: Uint8Array) {
      await writable.write(new Uint8Array(chunk));
    },
    async finalize() {
      if (!closed) {
        closed = true;
        await writable.close();
      }
      const opfsFile = await handle.getFile();
      const typedFile = new File([opfsFile], safeName, {
        type: mimeType || opfsFile.type || 'application/octet-stream',
      });
      objectUrl = URL.createObjectURL(typedFile);
      return {
        savedDirectly: false,
        downloadUrl: objectUrl,
        file: typedFile,
      };
    },
    async abort() {
      if (!closed) {
        closed = true;
        await writable.abort().catch(() => undefined);
      }
      await tempDir.removeEntry(tempKey).catch(() => undefined);
    },
    async cleanup() {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = undefined;
      }
      await tempDir.removeEntry(tempKey).catch(() => undefined);
    },
  };
}

/**
 * Tier 3: Chunked Blob fallback when neither File System Access nor OPFS is available.
 */
export function createBlobWriter(
  rawFilename: string,
  mimeType: string,
): IncomingFileWriter {
  const safeName = sanitizeFilename(rawFilename);
  const chunks: BlobPart[] = [];
  let objectUrl: string | undefined;

  return {
    mode: 'blob',
    async writeChunk(chunk: Uint8Array) {
      // Copy slice into independent ArrayBuffer for Blob storage
      chunks.push(new Uint8Array(chunk));
    },
    async finalize() {
      const blob = new Blob(chunks, { type: mimeType || 'application/octet-stream' });
      chunks.length = 0;
      const file = new File([blob], safeName, { type: blob.type });
      objectUrl = URL.createObjectURL(file);
      return {
        savedDirectly: false,
        downloadUrl: objectUrl,
        file,
      };
    },
    async abort() {
      chunks.length = 0;
    },
    async cleanup() {
      chunks.length = 0;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = undefined;
      }
    },
  };
}

export async function createAutoIncomingWriter(
  transferId: string,
  rawFilename: string,
  mimeType: string,
): Promise<IncomingFileWriter> {
  const caps = detectStorageCapabilities();
  if (caps.supportsOPFS) {
    try {
      return await createOpfsWriter(transferId, rawFilename, mimeType);
    } catch {
      // Private browsing / quota restrictions can reject OPFS; fall back cleanly
    }
  }
  return createBlobWriter(rawFilename, mimeType);
}
