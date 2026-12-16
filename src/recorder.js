import { outputSize } from './video-layout.js?v=native-2';
import {
  AUDIO_MIME_CANDIDATES,
  extensionForMime,
  recordedBlob,
  startNativeRecorder,
  videoMimeCandidates,
} from './recording-formats.js?v=native-2';
import { createSessionId } from './recording-store.js?v=native-2';

export class ScreenRecorder extends EventTarget {
  #store = null;
  #mediaRecorder = null;
  #audioRecorder = null;
  #displayStream = null;
  #microphoneStream = null;
  #mixedStream = null;
  #audioContext = null;
  #worker = null;
  #processorTrack = null;
  #outputTrack = null;
  #startedAt = 0;
  #stoppedAt = 0;
  #pausedAt = 0;
  #totalPausedMs = 0;
  #starting = false;
  #stopping = false;
  #lastHasAudio = false;
  #releaseSessionLock = null;
  #interruptedReason = '';

  constructor({ store = null } = {}) {
    super();
    this.#store = store;
  }

  get state() {
    return this.#mediaRecorder?.state ?? 'inactive';
  }
  get elapsedMs() {
    if (!this.#startedAt) return 0;
    const end =
      this.#stoppedAt ||
      (this.state === 'paused' ? this.#pausedAt : performance.now());
    return Math.max(0, end - this.#startedAt - this.#totalPausedMs);
  }
  #warn(message) {
    this.dispatchEvent(new CustomEvent('warning', { detail: message }));
  }

  async start({
    includeMicrophone = true,
    includeSystemAudio = true,
    surface = 'browser',
    quality = '1080',
    frameRate = 30,
    saveAudioSeparately = true,
  } = {}) {
    if (this.#starting || this.state !== 'inactive' || this.#stopping)
      throw new Error('Ya hay una captura en curso.');
    if (
      !navigator.mediaDevices?.getDisplayMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      throw new Error(
        'La captura de pantalla requiere un navegador compatible y HTTPS. Prueba Chrome o Edge en computador.',
      );
    }
    this.#starting = true;
    try {
      // Call before another await would lose the user's activation.
      this.#displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: Number(frameRate), max: Number(frameRate) },
          displaySurface: surface,
        },
        audio: includeSystemAudio
          ? {
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
            }
          : false,
        preferCurrentTab: false,
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'include',
        systemAudio: includeSystemAudio ? 'include' : 'exclude',
      });
      const displayTrack = this.#displayStream.getVideoTracks()[0];
      if (!displayTrack || displayTrack.readyState === 'ended')
        throw new Error(
          'La ventana dejó de compartirse. Vuelve a seleccionarla.',
        );
      displayTrack.contentHint = 'detail';
      const warnings = [];
      if (includeMicrophone) {
        try {
          this.#microphoneStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
            video: false,
          });
        } catch {
          warnings.push(
            'No se pudo acceder al micrófono. La captura continúa sin tu voz.',
          );
        }
      }
      if (includeSystemAudio && !this.#displayStream.getAudioTracks().length) {
        warnings.push(
          'No se compartió audio. Para grabarlo, elige una pestaña y activa «Compartir audio» en el navegador.',
        );
      }
      const dimensions = outputSize(displayTrack.getSettings(), quality);
      const stableTrack = await this.#stabilizeVideo(displayTrack, dimensions);
      const stabilized = stableTrack !== displayTrack;
      if (!stabilized)
        warnings.push(
          'Este navegador no admite el ajuste estable del video. Usa Chrome o Edge para redimensionar la ventana durante la captura.',
        );
      if (displayTrack.readyState === 'ended')
        throw new Error('La captura se cerró antes de iniciar.');
      this.#mixedStream = await this.#composeStream(stableTrack);
      const pixels = dimensions.width * dimensions.height;
      const options = {
        videoBitsPerSecond: Math.round(
          Math.max(4_000_000, Math.min(20_000_000, pixels * 4)) *
            (Number(frameRate) / 30),
        ),
        audioBitsPerSecond: 192_000,
        // Force periodic keyframes so fragmented MP4 flushes playable chunks
        // to IndexedDB every ~2 s instead of buffering until stop().
        videoKeyFrameIntervalDuration: 2000,
      };
      this.#lastHasAudio = this.#mixedStream.getAudioTracks().length > 0;
      this.#interruptedReason = '';
      const sessionId = createSessionId();
      const canPersist = Boolean(this.#store?.isSupported);
      let persisting = canPersist;
      let sessionCreated = false;
      let persistenceWarned = false;
      let writeQueue = Promise.resolve();
      let videoSeq = 0;
      let audioSeq = 0;
      const persistedCount = { video: 0, audio: 0 };
      const videoFallbackChunks = [];
      const audioFallbackChunks = [];
      const enqueueChunk = (kind, chunk, mimeType) => {
        if (!canPersist) {
          (kind === 'video' ? videoFallbackChunks : audioFallbackChunks).push(
            chunk,
          );
          return;
        }
        const seq = kind === 'video' ? videoSeq++ : audioSeq++;
        writeQueue = writeQueue.then(async () => {
          if (!persisting) {
            (kind === 'video' ? videoFallbackChunks : audioFallbackChunks).push(
              chunk,
            );
            return;
          }
          const result = await this.#store.appendChunk(
            sessionId,
            kind,
            seq,
            chunk,
            {
              durationMs: this.elapsedMs,
              mimeType,
            },
          );
          if (result.ok) {
            persistedCount[kind] += 1;
            const videoBytes = result.session?.videoBytes || 0;
            const audioBytes = result.session?.audioBytes || 0;
            this.dispatchEvent(
              new CustomEvent('backup', {
                detail: {
                  sessionId,
                  bytes: videoBytes + audioBytes,
                  videoBytes,
                  audioBytes,
                  videoChunks: result.session?.videoChunks || 0,
                  audioChunks: result.session?.audioChunks || 0,
                },
              }),
            );
            return;
          }
          persisting = false;
          (kind === 'video' ? videoFallbackChunks : audioFallbackChunks).push(
            chunk,
          );
          if (!persistenceWarned) {
            persistenceWarned = true;
            this.#warn(
              'No se pudo guardar el respaldo en disco (espacio o permisos). La grabación continúa en memoria.',
            );
          }
        });
      };
      let audioStopped = Promise.resolve(null);
      let resolveStopped;
      let rejectStopped;
      const stopped = new Promise((resolve, reject) => {
        resolveStopped = resolve;
        rejectStopped = reject;
      });
      let recordingError = null;
      this.#startedAt = performance.now();
      this.#stoppedAt = 0;
      this.#pausedAt = 0;
      this.#totalPausedMs = 0;
      const mediaRecorder = startNativeRecorder(
        this.#mixedStream,
        options,
        videoMimeCandidates(this.#lastHasAudio),
        {
          dataavailable: (event) => {
            if (event.data?.size)
              enqueueChunk('video', event.data, event.target.mimeType);
          },
          error: (event) => {
            recordingError =
              event.error || new Error('La grabación se interrumpió.');
            this.#warn(
              'El navegador interrumpió la captura. Se conservará el video recibido hasta ese momento.',
            );
          },
          stop: async (event) => {
            this.#freezeClock();
            if (this.#audioRecorder?.state !== 'inactive')
              this.#audioRecorder?.stop();
            // Preserve both final chunks before releasing the shared audio tracks.
            const audioStopInfo = await audioStopped;
            await writeQueue;
            let stored = null;
            if (
              canPersist &&
              (persistedCount.video > 0 || persistedCount.audio > 0)
            ) {
              stored = await this.#store.readSessionChunks(sessionId);
            }
            const videoChunks = [
              ...(stored?.videoChunks || []),
              ...videoFallbackChunks,
            ];
            const audioChunks = [
              ...(stored?.audioChunks || []),
              ...audioFallbackChunks,
            ];
            videoFallbackChunks.length = 0;
            audioFallbackChunks.length = 0;
            const blob = recordedBlob(event.target, videoChunks);
            let audio = null;
            if (audioStopInfo) {
              const audioBlob = recordedBlob(
                { mimeType: audioStopInfo.mimeType },
                audioChunks,
              );
              if (!audioBlob.size) {
                this.#warn(
                  'No se pudo guardar el audio separado. Descarga el video.',
                );
              } else {
                audio = {
                  blob: audioBlob,
                  extension: extensionForMime(audioBlob.type),
                };
              }
            }
            let persistedSessionId = null;
            if (canPersist && sessionCreated) {
              if (persisting && blob.size > 0) {
                await this.#store.markCompleted(sessionId, {
                  durationMs: this.elapsedMs,
                  videoMimeType: blob.type,
                  audioMimeType: audio?.blob.type || '',
                  hasAudio: this.#lastHasAudio,
                  interruptedReason: this.#interruptedReason,
                });
                persistedSessionId = sessionId;
              } else {
                await this.#store.deleteSession(sessionId);
              }
            }
            this.#releaseSessionLock?.();
            this.#releaseSessionLock = null;
            this.#cleanupTracks();
            this.#stopping = false;
            if (!blob.size)
              rejectStopped(
                recordingError ||
                  new Error(
                    'La grabación está vacía. Mantén la ventana visible e inténtalo nuevamente.',
                  ),
              );
            else
              resolveStopped({
                blob,
                mimeType: blob.type,
                extension: extensionForMime(blob.type),
                durationMs: this.elapsedMs,
                hasAudio: this.#lastHasAudio,
                audio,
                sessionId: persistedSessionId,
                interruptedReason: this.#interruptedReason,
              });
          },
        },
      );
      this.#mediaRecorder = mediaRecorder;
      if (canPersist) {
        this.#releaseSessionLock = this.#store.acquireSessionLock(sessionId);
        this.#store.requestPersistence();
        writeQueue = writeQueue.then(async () => {
          const created = await this.#store.createSession({
            id: sessionId,
            videoMimeType: mediaRecorder.mimeType,
            hasAudio: this.#lastHasAudio,
          });
          if (created) sessionCreated = true;
          else persisting = false;
        });
      }
      if (saveAudioSeparately && this.#lastHasAudio)
        audioStopped = this.#startAudioRecording(warnings, enqueueChunk);
      if (!mediaRecorder.mimeType.toLowerCase().startsWith('video/mp4'))
        warnings.push(
          'Esta captura se guardará en el formato nativo del navegador. Si es WebM, se descargará como WebM. Para obtener MP4 directo, usa un navegador y equipo que admitan ese formato.',
        );
      displayTrack.addEventListener('ended', () => this.stop(), { once: true });
      displayTrack.addEventListener('mute', () =>
        this.#warn(
          'La ventana dejó de enviar imagen. Mantén la ventana abierta y evita minimizarla; el sistema puede suspender la captura.',
        ),
      );
      return {
        stopped,
        sessionId: canPersist ? sessionId : null,
        backupEnabled: canPersist,
        stream: this.#mixedStream,
        stabilized,
        dimensions,
        warnings,
        hasAudio: this.#lastHasAudio,
        mimeType: mediaRecorder.mimeType,
        surface: displayTrack.getSettings().displaySurface || surface,
      };
    } catch (error) {
      this.#releaseSessionLock?.();
      this.#releaseSessionLock = null;
      this.#cleanupTracks();
      throw error;
    } finally {
      this.#starting = false;
    }
  }

  pause() {
    if (this.state !== 'recording' || this.#stopping) return;
    this.#mediaRecorder.pause();
    if (this.#audioRecorder?.state === 'recording') this.#audioRecorder.pause();
    this.#pausedAt = performance.now();
  }
  resume() {
    if (this.state !== 'paused' || this.#stopping) return;
    this.#mediaRecorder.resume();
    if (this.#audioRecorder?.state === 'paused') this.#audioRecorder.resume();
    this.#totalPausedMs += performance.now() - this.#pausedAt;
    this.#pausedAt = 0;
  }
  #freezeClock() {
    if (!this.#stoppedAt) this.#stoppedAt = this.#pausedAt || performance.now();
  }
  stop(reason = '') {
    if (this.state === 'inactive' || this.#stopping) return;
    if (reason) this.#interruptedReason = reason;
    this.#freezeClock();
    this.#stopping = true;
    this.#mediaRecorder.stop();
    if (this.#audioRecorder && this.#audioRecorder.state !== 'inactive')
      this.#audioRecorder.stop();
    // Cleanup after BOTH MediaRecorders emit their final chunks and stop events.
  }

  #startAudioRecording(warnings, enqueueChunk) {
    let finish;
    const stopped = new Promise((resolve) => {
      finish = resolve;
    });
    try {
      this.#audioRecorder = startNativeRecorder(
        new MediaStream(this.#mixedStream.getAudioTracks()),
        { audioBitsPerSecond: 192_000 },
        AUDIO_MIME_CANDIDATES,
        {
          dataavailable: (event) => {
            if (event.data?.size)
              enqueueChunk('audio', event.data, event.target.mimeType);
          },
          error: () =>
            this.#warn(
              'El navegador interrumpió el audio separado. El video sigue disponible con el audio que pudo grabarse.',
            ),
          stop: (event) => {
            finish({ mimeType: event.target.mimeType || '' });
          },
        },
      );
    } catch {
      this.#audioRecorder = null;
      warnings.push(
        'No se pudo iniciar el audio separado. El video conservará su pista de audio.',
      );
      finish(null);
    }
    return stopped;
  }

  async #stabilizeVideo(displayTrack, dimensions) {
    if (
      typeof MediaStreamTrackProcessor === 'undefined' ||
      typeof MediaStreamTrackGenerator === 'undefined' ||
      typeof Worker === 'undefined' ||
      typeof OffscreenCanvas === 'undefined' ||
      typeof VideoFrame === 'undefined'
    )
      return displayTrack;
    try {
      this.#processorTrack = displayTrack.clone();
      const processor = new MediaStreamTrackProcessor({
        track: this.#processorTrack,
        maxBufferSize: 2,
      });
      this.#outputTrack = new MediaStreamTrackGenerator({ kind: 'video' });
      this.#outputTrack.contentHint = 'detail';
      const worker = new Worker(
        new URL('./capture-worker.js?v=native-2', import.meta.url),
        {
          type: 'module',
        },
      );
      this.#worker = worker;
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('El ajuste de video no respondió.')),
          5000,
        );
        const finish = (error) => {
          clearTimeout(timeout);
          worker.removeEventListener('message', onMessage);
          worker.removeEventListener('error', onError);
          error ? reject(error) : resolve();
        };
        const onMessage = ({ data }) => {
          if (data.type === 'ready') finish();
          else if (data.type === 'error') finish(new Error(data.message));
        };
        const onError = () =>
          finish(new Error('No se pudo iniciar el ajuste de video.'));
        worker.addEventListener('message', onMessage);
        worker.addEventListener('error', onError);
        worker.postMessage(
          {
            type: 'start',
            readable: processor.readable,
            writable: this.#outputTrack.writable,
            ...dimensions,
          },
          [processor.readable, this.#outputTrack.writable],
        );
      });
      const interrupted = () => {
        if (this.state !== 'inactive' && !this.#stopping) {
          this.#warn(
            'Se interrumpió el ajuste de video. Se guardará lo grabado hasta este momento.',
          );
          this.stop();
        }
      };
      worker.addEventListener('message', ({ data }) => {
        if (data.type === 'error' || data.type === 'ended') interrupted();
      });
      worker.addEventListener('error', interrupted);
      return this.#outputTrack;
    } catch {
      this.#worker?.terminate();
      this.#processorTrack?.stop();
      this.#outputTrack?.stop();
      this.#worker = null;
      this.#processorTrack = null;
      this.#outputTrack = null;
      return displayTrack;
    }
  }

  async #composeStream(videoTrack) {
    const displayAudio = this.#displayStream.getAudioTracks();
    const micAudio = this.#microphoneStream?.getAudioTracks() || [];
    if (!displayAudio.length || !micAudio.length)
      return new MediaStream([videoTrack, ...displayAudio, ...micAudio]);
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    this.#audioContext = new AudioContextClass();
    await this.#audioContext.resume();
    const destination = this.#audioContext.createMediaStreamDestination();
    // Two full-scale sources sum below 1.0, leaving headroom for the mix.
    for (const tracks of [displayAudio, micAudio]) {
      const source = this.#audioContext.createMediaStreamSource(
        new MediaStream(tracks),
      );
      const gain = this.#audioContext.createGain();
      gain.gain.value = 0.45;
      source.connect(gain).connect(destination);
    }
    return new MediaStream([
      videoTrack,
      ...destination.stream.getAudioTracks(),
    ]);
  }

  #cleanupTracks() {
    this.#worker?.terminate();
    this.#processorTrack?.stop();
    this.#outputTrack?.stop();
    for (const stream of [
      this.#displayStream,
      this.#microphoneStream,
      this.#mixedStream,
    ])
      stream?.getTracks().forEach((track) => track.stop());
    this.#audioContext?.close().catch(() => undefined);
    this.#worker = null;
    this.#processorTrack = null;
    this.#outputTrack = null;
    this.#displayStream = null;
    this.#microphoneStream = null;
    this.#mixedStream = null;
    this.#audioContext = null;
    this.#audioRecorder = null;
  }
}
