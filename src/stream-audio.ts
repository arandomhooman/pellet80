// Live AudioWorklet sound driver for the emulated arcade boards (src/wsg-worklet.ts + src/board/worklet-core.ts +
// src/mappy/n15xx-core.ts). Runs the board's sound chip synthesis (the Pac-Man board's Namco WSG, the Super Pac-Man
// board's Namco 15XX) and band-limited resampling off the main thread; the main thread only posts each 60.606 Hz
// video frame's sound registers, as the machine hands them over (src/machine.ts: SoundFrame). Zero hardcoded ROM
// sound tables.
import type { SoundFrame, SoundSetup } from './machine.ts';

/** 1.0 = WSG full scale (3 voices at volume 15); loudest mixes peak near 0.65, so nothing clips. 0.77 is
 *  30% under the 1.1 of earlier builds: the level at VOLUME 100%.
 *  The 15XX's own level (N15XX_GAIN in src/mappy/n15xx-core.ts) is set against it. */
const MASTER_GAIN = 0.77;

type Waves = readonly (readonly number[])[];

export type LiveAudioCtx =
  Pick<AudioContext, 'sampleRate' | 'state' | 'destination' | 'resume' | 'suspend' | 'createGain'> & {
    audioWorklet?: AudioContext['audioWorklet'];
  };

export class LiveSound {
  private ctx: LiveAudioCtx | null = null;
  private gain: GainNode | null = null;
  private streamNode: AudioWorkletNode | null = null;
  private streamOpening = false;
  private streamWanted = false;
  private workletUrl: string | null = null;
  /** The WSG's waveforms, once a Pac-Man board has been set up. */
  private waves: Waves | null = null;
  /** The 15XX's waveforms, while a Super Pac-Man board is the one set up (null for a WSG board). */
  private n15xx: Waves | null = null;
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

  /** Set up for a board's sound chip, before its first frame: the worklet then plays that chip. */
  setup(s: SoundSetup) {
    switch (s.kind) {
      case 'wsg': this.setWaves(s.waves); break;
      case 'n15xx': this.set15xx(s.waves); break;
    }
  }

  /** Supply the 8x32 4-bit waveforms from sound PROM 82s126.1m (stored for late worklet init, or posted live); the
   *  WSG becomes the chip the worklet plays. */
  setWaves(waves: Waves) {
    this.waves = waves;
    this.n15xx = null;
    this.streamNode?.port.postMessage({ type: 'waves', waves });
  }

  /** Supply the 15XX's 8x32 4-bit waveforms (stored for late worklet init, or posted live); the 15XX becomes the chip
   *  the worklet plays. */
  set15xx(waves: Waves) {
    this.n15xx = waves;
    this.streamNode?.port.postMessage({ type: 'n15xx', waves });
  }

  /** Told when the worklet cannot be loaded and the board stays silent; kept for the retry from unlock(). */
  private onFail: (() => void) | undefined;

  /** Load the dedicated synth AudioWorklet once, set up for the board set up last (src/wsg-worklet.ts:
   *  SynthOptions). `onFail` is called when it cannot be loaded, so the app can tell the player. */
  openStream(workletUrl: string, onFail = this.onFail) {
    this.workletUrl = workletUrl;
    this.onFail = onFail;
    this.streamWanted = true;
    if (this.streamNode || this.streamOpening || !this.ctx || !this.gain) return;
    const c = this.ctx;
    if (!c.audioWorklet) {
      this.streamWanted = false;
      console.warn('AudioWorklet unavailable (requires a secure context); the emulated board is silent');
      onFail?.();
      return;
    }
    this.streamOpening = true;
    c.audioWorklet.addModule(workletUrl).then(() => {
      const processorOptions = this.n15xx
        ? { cushion: 4, max: 9, waves: this.waves, synth: 'n15xx', n15xx: this.n15xx }
        : { cushion: 4, max: 9, waves: this.waves };
      const node = new AudioWorkletNode(c as AudioContext, 'wsg-synth', {
        numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1], processorOptions,
      });
      node.connect(this.gain!);
      this.streamNode = node;
    }).catch((e) => {
      this.streamWanted = false;
      console.warn('WSG synth AudioWorklet failed to load; the emulated board is silent', e);
      onFail?.();
    }).finally(() => { this.streamOpening = false; });
  }

  /** Post one 60.606 Hz frame of the sound chip to the AudioWorklet thread: the WSG's is its Int32Array (registers and
   *  the frame's register writes) or its 9 integers, the 15XX's its Uint32Array (registers and the frame's register
   *  writes). */
  pushFrame(f: SoundFrame) {
    if (!this.streamActive) return;
    switch (f.kind) {
      case 'wsg': this.streamNode!.port.postMessage(f.regs); break;
      case 'n15xx': this.streamNode!.port.postMessage(f.regs); break;
    }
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
