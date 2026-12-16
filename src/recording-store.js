// Local durable recording backup backed by IndexedDB (zero external dependencies).
// Commits each MediaRecorder chunk atomically so recordings survive battery loss,
// browser crashes, or accidental reloads.

export const DB_NAME = 'screencribe-recovery';
export const DB_VERSION = 1;
const SESSIONS_STORE = 'sessions';
const CHUNKS_STORE = 'chunks';

function transactionPromise(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error || new Error('IndexedDB transaction failed'));
    transaction.onabort = () =>
      reject(transaction.error || new Error('IndexedDB transaction aborted'));
  });
}

export function createSessionId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export class RecordingStore {
  #idb;
  #keyRange;
  #storage;
  #locks;
  #dbPromise = null;

  constructor({
    idb = globalThis.indexedDB,
    keyRange = globalThis.IDBKeyRange,
    storage = globalThis.navigator?.storage,
    locks = globalThis.navigator?.locks,
  } = {}) {
    this.#idb = idb || null;
    this.#keyRange = keyRange || null;
    this.#storage = storage || null;
    this.#locks = locks || null;
  }

  get isSupported() {
    return Boolean(this.#idb?.open);
  }

  #chunksRange(sessionId, kind = null) {
    if (!this.#keyRange?.bound) return null;
    if (kind) {
      return this.#keyRange.bound(
        [sessionId, kind, 0],
        [sessionId, kind, Number.MAX_SAFE_INTEGER],
      );
    }
    return this.#keyRange.bound(
      [sessionId, '', 0],
      [sessionId, '\uffff', Number.MAX_SAFE_INTEGER],
    );
  }

  async requestPersistence() {
    if (!this.#storage?.persist) return false;
    try {
      return Boolean(await this.#storage.persist());
    } catch {
      return false;
    }
  }

  acquireSessionLock(sessionId) {
    if (!this.#locks?.request) return () => {};
    let released = false;
    let resolveLock = null;
    this.#locks
      .request(`screencribe-session-${sessionId}`, () => {
        if (released) return Promise.resolve();
        return new Promise((resolve) => {
          resolveLock = resolve;
        });
      })
      .catch(() => undefined);
    return () => {
      released = true;
      resolveLock?.();
      resolveLock = null;
    };
  }

  async #isSessionLocked(sessionId) {
    if (!this.#locks?.request) return false;
    try {
      return await this.#locks.request(
        `screencribe-session-${sessionId}`,
        { ifAvailable: true },
        (lock) => !lock,
      );
    } catch {
      return false;
    }
  }

  async #open() {
    if (!this.isSupported) return null;
    if (this.#dbPromise) return this.#dbPromise;
    this.#dbPromise = new Promise((resolve) => {
      try {
        const request = this.#idb.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(SESSIONS_STORE)) {
            db.createObjectStore(SESSIONS_STORE, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(CHUNKS_STORE)) {
            db.createObjectStore(CHUNKS_STORE, {
              keyPath: ['sessionId', 'kind', 'seq'],
            });
          }
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => {
            db.close();
            this.#dbPromise = null;
          };
          resolve(db);
        };
        request.onerror = () => {
          this.#dbPromise = null;
          resolve(null);
        };
        request.onblocked = () => {
          this.#dbPromise = null;
          resolve(null);
        };
      } catch {
        this.#dbPromise = null;
        resolve(null);
      }
    });
    return this.#dbPromise;
  }

  async createSession({
    id = createSessionId(),
    videoMimeType = '',
    audioMimeType = '',
    hasAudio = false,
    createdAt = Date.now(),
  } = {}) {
    const db = await this.#open();
    if (!db) return null;
    const session = {
      id,
      status: 'recording',
      createdAt,
      updatedAt: createdAt,
      durationMs: 0,
      videoMimeType,
      audioMimeType,
      videoBytes: 0,
      audioBytes: 0,
      videoChunks: 0,
      audioChunks: 0,
      hasAudio,
      videoDownloaded: false,
      audioDownloaded: false,
      interruptedReason: '',
    };
    try {
      const tx = db.transaction(SESSIONS_STORE, 'readwrite');
      tx.objectStore(SESSIONS_STORE).put(session);
      await transactionPromise(tx);
      return session;
    } catch {
      return null;
    }
  }

  async appendChunk(
    sessionId,
    kind,
    seq,
    data,
    { durationMs = 0, mimeType = '' } = {},
  ) {
    const db = await this.#open();
    if (!db) return { ok: false, error: new Error('Storage unavailable') };
    try {
      const tx = db.transaction([CHUNKS_STORE, SESSIONS_STORE], 'readwrite');
      const chunksStore = tx.objectStore(CHUNKS_STORE);
      const sessionsStore = tx.objectStore(SESSIONS_STORE);
      let updatedSession = null;
      chunksStore.put({ sessionId, kind, seq, data });
      const getReq = sessionsStore.get(sessionId);
      getReq.onsuccess = () => {
        const existing = getReq.result || {
          id: sessionId,
          status: 'recording',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          durationMs: 0,
          videoMimeType: '',
          audioMimeType: '',
          videoBytes: 0,
          audioBytes: 0,
          videoChunks: 0,
          audioChunks: 0,
          hasAudio: false,
          videoDownloaded: false,
          audioDownloaded: false,
          interruptedReason: '',
        };
        const session = { ...existing, updatedAt: Date.now() };
        if (Number.isFinite(durationMs) && durationMs > session.durationMs) {
          session.durationMs = durationMs;
        }
        const chunkMime = data?.type || mimeType || '';
        if (kind === 'video') {
          session.videoBytes += data?.size || 0;
          session.videoChunks += 1;
          if (!session.videoMimeType && chunkMime) {
            session.videoMimeType = chunkMime;
          }
        } else {
          session.audioBytes += data?.size || 0;
          session.audioChunks += 1;
          if (!session.audioMimeType && chunkMime) {
            session.audioMimeType = chunkMime;
          }
        }
        updatedSession = session;
        sessionsStore.put(session);
      };
      await transactionPromise(tx);
      return { ok: true, session: updatedSession };
    } catch (error) {
      return { ok: false, error };
    }
  }

  async markCompleted(
    sessionId,
    {
      durationMs,
      videoMimeType,
      audioMimeType,
      hasAudio,
      interruptedReason = '',
    } = {},
  ) {
    const db = await this.#open();
    if (!db) return null;
    try {
      const tx = db.transaction(SESSIONS_STORE, 'readwrite');
      const store = tx.objectStore(SESSIONS_STORE);
      let updatedSession = null;
      const getReq = store.get(sessionId);
      getReq.onsuccess = () => {
        const existing = getReq.result;
        if (!existing) return;
        updatedSession = {
          ...existing,
          status: 'completed',
          updatedAt: Date.now(),
          durationMs: Number.isFinite(durationMs)
            ? Math.max(existing.durationMs, durationMs)
            : existing.durationMs,
          videoMimeType: videoMimeType || existing.videoMimeType,
          audioMimeType: audioMimeType || existing.audioMimeType,
          hasAudio:
            typeof hasAudio === 'boolean' ? hasAudio : existing.hasAudio,
          interruptedReason: interruptedReason || existing.interruptedReason,
        };
        store.put(updatedSession);
      };
      await transactionPromise(tx);
      return updatedSession;
    } catch {
      return null;
    }
  }

  async markDownloaded(sessionId, kind) {
    const db = await this.#open();
    if (!db) return { deleted: false, session: null };
    try {
      const tx = db.transaction([CHUNKS_STORE, SESSIONS_STORE], 'readwrite');
      const chunksStore = tx.objectStore(CHUNKS_STORE);
      const sessionsStore = tx.objectStore(SESSIONS_STORE);
      let deleted = false;
      let updatedSession = null;
      const getReq = sessionsStore.get(sessionId);
      getReq.onsuccess = () => {
        const existing = getReq.result;
        if (!existing) {
          deleted = true;
          return;
        }
        updatedSession = {
          ...existing,
          updatedAt: Date.now(),
          videoDownloaded:
            kind === 'video' ? true : Boolean(existing.videoDownloaded),
          audioDownloaded:
            kind === 'audio' ? true : Boolean(existing.audioDownloaded),
        };
        const videoDone =
          updatedSession.videoChunks === 0 || updatedSession.videoDownloaded;
        const audioDone =
          updatedSession.audioChunks === 0 || updatedSession.audioDownloaded;
        if (videoDone && audioDone) {
          deleted = true;
          sessionsStore.delete(sessionId);
          const range = this.#chunksRange(sessionId);
          if (range) chunksStore.delete(range);
        } else {
          sessionsStore.put(updatedSession);
        }
      };
      await transactionPromise(tx);
      return { deleted, session: updatedSession };
    } catch {
      return { deleted: false, session: null };
    }
  }

  async readSessionChunks(sessionId) {
    const db = await this.#open();
    if (!db) return null;
    try {
      const tx = db.transaction([SESSIONS_STORE, CHUNKS_STORE], 'readonly');
      const sessionsStore = tx.objectStore(SESSIONS_STORE);
      const chunksStore = tx.objectStore(CHUNKS_STORE);
      let session = null;
      let videoRecords = [];
      let audioRecords = [];
      const sessionReq = sessionsStore.get(sessionId);
      sessionReq.onsuccess = () => {
        session = sessionReq.result || null;
      };
      const videoReq = chunksStore.getAll(this.#chunksRange(sessionId, 'video'));
      videoReq.onsuccess = () => {
        videoRecords = videoReq.result || [];
      };
      const audioReq = chunksStore.getAll(this.#chunksRange(sessionId, 'audio'));
      audioReq.onsuccess = () => {
        audioRecords = audioReq.result || [];
      };
      await transactionPromise(tx);
      if (!session) return null;
      return {
        session,
        videoChunks: videoRecords.map((record) => record.data).filter(Boolean),
        audioChunks: audioRecords.map((record) => record.data).filter(Boolean),
      };
    } catch {
      return null;
    }
  }

  async readSession(sessionId) {
    const loaded = await this.readSessionChunks(sessionId);
    if (!loaded) return null;
    const { session, videoChunks, audioChunks } = loaded;
    const videoMime =
      videoChunks.find((chunk) => chunk.size && chunk.type)?.type ||
      session.videoMimeType ||
      '';
    const audioMime =
      audioChunks.find((chunk) => chunk.size && chunk.type)?.type ||
      session.audioMimeType ||
      '';
    return {
      session,
      videoBlob: videoChunks.length
        ? new Blob(videoChunks, { type: videoMime })
        : null,
      audioBlob: audioChunks.length
        ? new Blob(audioChunks, { type: audioMime })
        : null,
    };
  }

  async listRecoverableSessions({ excludeSessionId = '' } = {}) {
    const db = await this.#open();
    if (!db) return [];
    try {
      const tx = db.transaction(SESSIONS_STORE, 'readonly');
      let sessions = [];
      const req = tx.objectStore(SESSIONS_STORE).getAll();
      req.onsuccess = () => {
        sessions = req.result || [];
      };
      await transactionPromise(tx);
      const recoverable = [];
      for (const session of sessions) {
        if (!session?.id || session.id === excludeSessionId) continue;
        if (await this.#isSessionLocked(session.id)) continue;
        const hasMedia = session.videoChunks > 0 || session.audioChunks > 0;
        const videoDone = session.videoChunks === 0 || session.videoDownloaded;
        const audioDone = session.audioChunks === 0 || session.audioDownloaded;
        if (
          !hasMedia ||
          (session.status === 'completed' && videoDone && audioDone)
        ) {
          await this.deleteSession(session.id);
          continue;
        }
        recoverable.push(session);
      }
      recoverable.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      return recoverable;
    } catch {
      return [];
    }
  }

  async deleteSession(sessionId) {
    if (!sessionId) return false;
    const db = await this.#open();
    if (!db) return false;
    try {
      const tx = db.transaction([CHUNKS_STORE, SESSIONS_STORE], 'readwrite');
      tx.objectStore(SESSIONS_STORE).delete(sessionId);
      const range = this.#chunksRange(sessionId);
      if (range) tx.objectStore(CHUNKS_STORE).delete(range);
      await transactionPromise(tx);
      return true;
    } catch {
      return false;
    }
  }

  async close() {
    if (!this.#dbPromise) return;
    const db = await this.#dbPromise;
    this.#dbPromise = null;
    db?.close();
  }
}
