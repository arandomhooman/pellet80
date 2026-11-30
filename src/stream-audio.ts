// Live AudioWorklet sound driver for the emulated arcade board (src/wsg-worklet.ts + src/board/worklet-core.ts).
// Runs 96 kHz Namco WSG synthesis and band-limited resampling off the main thread; the main thread only posts the
// 9 register numbers per 60.606 Hz video frame. Zero hardcoded ROM sound tables.
import type { WsgRegTuple } from './board/worklet-core.ts';

/** 1.0 = WSG full scale (3 voices at volume 15); loudest mixes peak near 0.65, keeping headroom with no clipping. */
const MASTER_GAIN = 1.1;

export type LiveAudioCtx =
  Pick<AudioContext, 'sampleRate' | 'state' | 'destination' | 'resume' | 'suspend' | 'createGain'> & {
    audioWorklet?: AudioContext['audioWorklet'];
  };

export interface WsgRegs { freq: readonly number[]; vol: readonly number[]; wave: readonly number[] }

export class LiveSound {
  private ctx: LiveAudioCtx | null = null;
  private gain: GainNode | null = null;
  private streamNode: AudioWorkletNode | null = null;
  private streamOpening = false;
  private streamWanted = false;
  private workletUrl: string | null = null;
  private waves: readonly (readonly number[])[] | null = null;
  /** Held while paused or on the game picker: taps do not resume the context. */
  private held = false;
  /** Held while backgrounded: suspends even outside play. */
  private hidden = false;
  private wasRunning = false;
  private resuming = false;
  private resumeGen = 0;
  muted = false;
  volume = 1;

  constructor() { if (typeof AudioContext !== 'undefined') this.init(); }

  init(ctx?: LiveAudioCtx) {
    if (this.ctx) return;
    try { this.ctx = ctx ?? new AudioContext(); } catch { return; }
    this.gain = this.ctx.createGain();
    this.gain.connect(this.ctx.destination);
    this.setMuted(this.muted);
  }

  private startResume(force = false) {
    if (!this.ctx || (this.resuming && !force)) return;
    const gen = ++this.resumeGen;
    this.resuming = true;
    void this.ctx.resume().catch(() => undefined).finally(() => {
      if (gen === this.resumeGen) this.resuming = false;
      if ((this.held || this.hidden) && this.ctx && this.ctx.state !== 'closed') {
        void this.ctx.suspend().catch(() => undefined);
      }
    });
  }

  /** From a user gesture: create context if needed, retry worklet open, and always resume if suspended/interrupted. */
  unlock() {
    if (typeof document !== 'undefined' && !document.hidden) this.hidden = false;
    if (!this.ctx) this.init();
    if (this.streamWanted && this.workletUrl && !this.streamNode && !this.streamOpening) {
      this.openStream(this.workletUrl);
    }
    if (this.ctx && !this.held && !this.hidden && this.ctx.state !== 'running') this.startResume(true);
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.gain) this.gain.gain.value = m ? 0 : MASTER_GAIN * this.volume;
  }

  setVolume(v: number) {
    this.volume = Math.min(1, Math.max(0, v));
    this.setMuted(this.muted);
  }

  get rate(): number { return this.ctx?.sampleRate ?? 48000; }

  /** True when the worklet is ready, unmuted, and active (or mid-resume, so the first frames after unpause aren't
   *  dropped). */
  get streamActive(): boolean {
    return !!this.streamNode && !this.muted && !this.held && !this.hidden &&
      (this.ctx?.state === 'running' || this.resuming);
  }

  /** Supply the 8x32 4-bit waveforms from sound PROM 82s126.1m (stored for late worklet init, or posted live). */
  setWaves(waves: readonly (readonly number[])[]) {
    this.waves = waves;
    this.streamNode?.port.postMessage({ type: 'waves', waves });
  }

  /** Load the dedicated WSG synth AudioWorklet once. */
  openStream(workletUrl: string) {
    this.workletUrl = workletUrl;
    this.streamWanted = true;
    if (this.streamNode || this.streamOpening || !this.ctx || !this.gain) return;
    const c = this.ctx;
    if (!c.audioWorklet) {
      this.streamWanted = false;
      console.warn('AudioWorklet unavailable (requires a secure context); the emulated board is silent');
      return;
    }
    this.streamOpening = true;
    c.audioWorklet.addModule(workletUrl).then(() => {
      const node = new AudioWorkletNode(c as AudioContext, 'wsg-synth', {
        numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1],
        processorOptions: { cushion: 4, max: 9, waves: this.waves },
      });
      node.connect(this.gain!);
      this.streamNode = node;
    }).catch((e) => {
      this.streamWanted = false;
      console.warn('WSG synth AudioWorklet failed to load; the emulated board is silent', e);
    }).finally(() => { this.streamOpening = false; });
  }

  /** Post one 60.606 Hz register snapshot (9 integers) to the AudioWorklet thread. */
  pushWsgFrame(f: WsgRegs) {
    if (!this.streamActive) return;
    const msg: WsgRegTuple = [
      f.freq[0], f.freq[1], f.freq[2],
      f.vol[0], f.vol[1], f.vol[2],
      f.wave[0], f.wave[1], f.wave[2],
    ];
    this.streamNode!.port.postMessage(msg);
  }

  /** Clear queued register frames and resampler history (game switch, reset, unmute). */
  flushStream() { this.streamNode?.port.postMessage('flush'); }
  stopAll() { this.flushStream(); }

  /** Paused or on the game picker: hold sound suspended until resume(). */
  suspend() {
    this.held = true;
    this.resumeGen++;
    this.resuming = false;
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.suspend().catch(() => undefined);
  }
  /** Active again: resume audio unless backgrounded. Force-retries even if an earlier non-gesture resume is pending. */
  resume() {
    if (typeof document !== 'undefined' && !document.hidden) this.hidden = false;
    this.held = false;
    if (!this.hidden) this.startResume(true);
  }

  /** App backgrounded / foregrounded: suspend even outside play so the worklet cannot drain battery idle. */
  setHidden(h: boolean) {
    if (h === this.hidden) return;
    this.hidden = h;
    if (h) {
      this.wasRunning = this.ctx?.state === 'running' || this.resuming;
      this.resumeGen++;
      this.resuming = false;
      if (this.ctx && this.ctx.state !== 'closed') void this.ctx.suspend().catch(() => undefined);
    } else {
      const shouldResume = this.wasRunning && !this.held;
      this.wasRunning = false;
      if (shouldResume) this.startResume(true);
    }
  }
}
