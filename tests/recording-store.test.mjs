import test from 'node:test';
import assert from 'node:assert/strict';
import { RecordingStore } from '../src/recording-store.js';

function compareKeys(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i++) {
      const diff = compareKeys(a[i], b[i]);
      if (diff !== 0) return diff;
    }
    return a.length - b.length;
  }
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

class FakeKeyRange {
  constructor(lower, upper) {
    this.lower = lower;
    this.upper = upper;
  }
  static bound(lower, upper) {
    return new FakeKeyRange(lower, upper);
  }
  includes(key) {
    return (
      compareKeys(key, this.lower) >= 0 && compareKeys(key, this.upper) <= 0
    );
  }
}

function keyOf(record, keyPath) {
  if (Array.isArray(keyPath)) return keyPath.map((field) => record[field]);
  return record[keyPath];
}

function createFakeIdb({ failNextPut = false } = {}) {
  const stores = new Map();
  let shouldFailPut = failNextPut;

  const db = {
    objectStoreNames: {
      contains: (name) => stores.has(name),
    },
    createObjectStore(name, { keyPath }) {
      const store = { keyPath, entries: [] };
      stores.set(name, store);
      return store;
    },
    close() {},
    transaction(storeNames) {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      const tx = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
        objectStore(name) {
          if (!names.includes(name)) throw new Error(`Unknown store ${name}`);
          const backing = stores.get(name);
          const schedule = (fn) => {
            const req = { result: undefined, error: null, onsuccess: null, onerror: null };
            queueMicrotask(() => {
              try {
                req.result = fn();
                req.onsuccess?.();
              } catch (error) {
                req.error = error;
                tx.error = error;
                req.onerror?.();
                tx.onerror?.();
              }
            });
            return req;
          };
          return {
            put(record) {
              return schedule(() => {
                if (shouldFailPut && name === 'chunks') {
                  shouldFailPut = false;
                  throw new DOMException('Disk full', 'QuotaExceededError');
                }
                const key = keyOf(record, backing.keyPath);
                const idx = backing.entries.findIndex(
                  ([existing]) => compareKeys(existing, key) === 0,
                );
                if (idx >= 0) backing.entries[idx] = [key, record];
                else backing.entries.push([key, record]);
                backing.entries.sort(([ka], [kb]) => compareKeys(ka, kb));
                return key;
              });
            },
            get(key) {
              return schedule(() => {
                const found = backing.entries.find(
                  ([existing]) => compareKeys(existing, key) === 0,
                );
                return found ? found[1] : undefined;
              });
            },
            getAll(range) {
              return schedule(() =>
                backing.entries
                  .filter(([key]) => (!range ? true : range.includes(key)))
                  .map(([, record]) => record),
              );
            },
            delete(keyOrRange) {
              return schedule(() => {
                backing.entries = backing.entries.filter(([key]) =>
                  keyOrRange instanceof FakeKeyRange
                    ? !keyOrRange.includes(key)
                    : compareKeys(key, keyOrRange) !== 0,
                );
              });
            },
          };
        },
      };
      setTimeout(() => {
        if (!tx.error) tx.oncomplete?.();
      }, 0);
      return tx;
    },
  };

  const idb = {
    open() {
      const req = {
        result: db,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };
      queueMicrotask(() => {
        if (!stores.size) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };

  return {
    idb,
    stores,
    triggerQuotaErrorOnNextChunk() {
      shouldFailPut = true;
    },
  };
}

function createFakeLocks() {
  const held = new Set();
  return {
    async request(name, optionsOrCb, maybeCb) {
      const options = typeof optionsOrCb === 'function' ? {} : optionsOrCb;
      const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
      if (held.has(name)) {
        if (options.ifAvailable) return cb(null);
        throw new Error('Lock busy');
      }
      held.add(name);
      try {
        return await cb({ name });
      } finally {
        held.delete(name);
      }
    },
  };
}

test('persists chunks incrementally and recovers an interrupted session in exact order', async () => {
  const fake = createFakeIdb();
  const locks = createFakeLocks();
  const store = new RecordingStore({
    idb: fake.idb,
    keyRange: FakeKeyRange,
    locks,
  });

  await store.createSession({
    id: 'session-1',
    videoMimeType: 'video/mp4',
    hasAudio: true,
    createdAt: 1_700_000_000_000,
  });
  const releaseLock = store.acquireSessionLock('session-1');

  await store.appendChunk(
    'session-1',
    'video',
    0,
    new Blob(['chunk-0-'], { type: 'video/mp4' }),
    { durationMs: 1000 },
  );
  await store.appendChunk(
    'session-1',
    'video',
    1,
    new Blob(['chunk-1'], { type: 'video/mp4' }),
    { durationMs: 2000 },
  );
  await store.appendChunk(
    'session-1',
    'audio',
    0,
    new Blob(['audio-0'], { type: 'audio/mp4' }),
    { durationMs: 2000 },
  );

  // While the recording tab holds its Web Lock, another tab does not see it as interrupted.
  assert.deepEqual(await store.listRecoverableSessions(), []);

  // Simulate power loss / tab death: lock is released without markCompleted().
  releaseLock();

  const recoverable = await store.listRecoverableSessions();
  assert.equal(recoverable.length, 1);
  assert.equal(recoverable[0].id, 'session-1');
  assert.equal(recoverable[0].status, 'recording');
  assert.equal(recoverable[0].durationMs, 2000);
  assert.equal(recoverable[0].videoChunks, 2);
  assert.equal(recoverable[0].audioChunks, 1);

  const restored = await store.readSession('session-1');
  assert.equal(restored.videoBlob.type, 'video/mp4');
  assert.equal(await restored.videoBlob.text(), 'chunk-0-chunk-1');
  assert.equal(restored.audioBlob.type, 'audio/mp4');
  assert.equal(await restored.audioBlob.text(), 'audio-0');
});

test('auto-deletes stored chunks only after all generated files are downloaded', async () => {
  const fake = createFakeIdb();
  const store = new RecordingStore({ idb: fake.idb, keyRange: FakeKeyRange });

  await store.createSession({ id: 'session-2', hasAudio: true });
  await store.appendChunk(
    'session-2',
    'video',
    0,
    new Blob(['vid'], { type: 'video/webm' }),
  );
  await store.appendChunk(
    'session-2',
    'audio',
    0,
    new Blob(['aud'], { type: 'audio/webm' }),
  );
  await store.markCompleted('session-2', { durationMs: 1500 });

  // Downloading only video keeps the separate audio recoverable.
  const first = await store.markDownloaded('session-2', 'video');
  assert.equal(first.deleted, false);
  assert.equal((await store.listRecoverableSessions()).length, 1);

  // Downloading audio finishes cleanup of both metadata and chunks.
  const second = await store.markDownloaded('session-2', 'audio');
  assert.equal(second.deleted, true);
  assert.equal((await store.listRecoverableSessions()).length, 0);
  assert.equal(fake.stores.get('chunks').entries.length, 0);
});

test('prunes empty sessions and handles quota failures without losing prior chunks', async () => {
  const fake = createFakeIdb();
  const store = new RecordingStore({ idb: fake.idb, keyRange: FakeKeyRange });

  await store.createSession({ id: 'empty-session' });
  await store.createSession({ id: 'partial-session' });
  const ok = await store.appendChunk(
    'partial-session',
    'video',
    0,
    new Blob(['saved'], { type: 'video/webm' }),
  );
  assert.equal(ok.ok, true);

  fake.triggerQuotaErrorOnNextChunk();
  const failed = await store.appendChunk(
    'partial-session',
    'video',
    1,
    new Blob(['overflow'], { type: 'video/webm' }),
  );
  assert.equal(failed.ok, false);

  const recoverable = await store.listRecoverableSessions();
  assert.deepEqual(
    recoverable.map((s) => s.id),
    ['partial-session'],
  );
  const restored = await store.readSession('partial-session');
  assert.equal(await restored.videoBlob.text(), 'saved');
});

test('degrades cleanly when IndexedDB is unavailable', async () => {
  const store = new RecordingStore({ idb: null, keyRange: null });
  assert.equal(store.isSupported, false);
  assert.equal(await store.createSession({ id: 'none' }), null);
  const res = await store.appendChunk('none', 'video', 0, new Blob(['x']));
  assert.equal(res.ok, false);
  assert.deepEqual(await store.listRecoverableSessions(), []);
});
