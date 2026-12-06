// Dedicated real-time AudioWorklet processor for the boards' sound chips (runs off the main thread): the Pac-Man
// board's Namco WSG (src/board/worklet-core.ts) and the Super Pac-Man board's Namco 15XX (src/mappy/n15xx-core.ts).
// One chip plays at a time; the sound driver (src/stream-audio.ts) picks it with a setup message.
// Loaded via `import wsgWorkletUrl from './wsg-worklet.ts?worker&url'` so Vite bundles it into a standalone asset.
//
// Messages: 'flush'; { type: 'waves', waves } loads the WSG's waveforms and makes the WSG the chip that plays;
// an Int32Array is one WSG frame with its register writes (src/board/worklet-core.ts: WsgFrame), and a 9-number
// array one WSG frame of registers alone; { type: 'n15xx', waves } loads the 15XX's waveforms and makes it the chip
// that plays; a Uint32Array is one 15XX frame (src/mappy/n15xx-core.ts: N15xxFrame). A frame for the chip that is not
// playing is dropped.
//
// A setup message means a new game: both chips start from silence, with no queued frames, voices or resampler
// history, whichever chip played before (the same chip included). Waveforms that are not 8 rows of 32 leave the chip
// silent. A frame that is not whole (src/board/worklet-core.ts: isWsgLogFrame, isWsgFrame; src/mappy/n15xx-core.ts:
// isN15xxFrame) is dropped like any other lost message, and any other message is ignored, so nothing the main thread
// posts throws here or puts NaN in the output. The checks run once per message, never in process().
import { WsgSynthCore, isWsgFrame, isWsgLogFrame, type WaveTable } from './board/worklet-core.ts';
import { N15xxSynthCore, isN15xxFrame } from './mappy/n15xx-core.ts';

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}
declare function registerProcessor(
  name: string,
  processorCtor: new (options?: AudioWorkletNodeOptions) => AudioWorkletProcessor,
): void;
declare const sampleRate: number;

/** What the main thread passes when it opens the node: the WSG's waveforms (or null), and for the 15XX its waveforms
 *  and synth: 'n15xx'. */
export interface SynthOptions {
  cushion?: number;
  max?: number;
  waves?: WaveTable | null;
  synth?: 'wsg' | 'n15xx';
  n15xx?: WaveTable | null;
}

/** The message routing, apart from the AudioWorklet globals so test/audio-worklet.ts can drive it. */
export class SynthRouter {
  readonly wsg: WsgSynthCore;
  n15xx: N15xxSynthCore | null = null;
  active: WsgSynthCore | N15xxSynthCore;
  private readonly rate: number;
  private readonly cushion: number;
  private readonly max: number;

  constructor(rate: number, p: SynthOptions = {}) {
    this.rate = rate;
    this.cushion = p.cushion ?? 4;
    this.max = p.max ?? 9;
    this.wsg = new WsgSynthCore(rate, this.cushion, this.max, p.waves);
    this.active = this.wsg;
    if (p.synth === 'n15xx') this.active = this.n15xx = new N15xxSynthCore(rate, this.cushion, this.max, p.n15xx);
  }

  /** A new game on `core`: both chips flushed, then `core` plays. */
  private start(core: WsgSynthCore | N15xxSynthCore) {
    this.wsg.flush();
    this.n15xx?.flush();
    this.active = core;
  }

  onMessage(d: unknown) {
    if (d === 'flush') {
      this.wsg.flush();
      this.n15xx?.flush();
    } else if (d instanceof Int32Array) {
      if (this.active === this.wsg && isWsgLogFrame(d)) this.wsg.pushFrame(d);
    } else if (Array.isArray(d)) {
      if (this.active === this.wsg && isWsgFrame(d)) this.wsg.pushFrame(d);
    } else if (d instanceof Uint32Array) {
      if (this.n15xx !== null && this.active === this.n15xx && isN15xxFrame(d)) this.n15xx.pushFrame(d);
    } else if (d !== null && typeof d === 'object' && 'type' in d) {
      const m = d as { type: unknown; waves?: unknown };
      if (m.type === 'waves') {
        this.wsg.setWaves(m.waves as WaveTable);
        this.start(this.wsg);
      } else if (m.type === 'n15xx') {
        const core = this.n15xx ?? (this.n15xx = new N15xxSynthCore(this.rate, this.cushion, this.max));
        core.setWaves(m.waves as WaveTable);
        this.start(core);
      }
    }
  }

  process(out: Float32Array) { this.active.process(out); }
}

// The AudioWorklet global scope has registerProcessor; Node (the tests) does not.
if (typeof registerProcessor === 'function') {
  class WsgSynthProcessor extends AudioWorkletProcessor {
    private readonly router: SynthRouter;
    constructor(o?: AudioWorkletNodeOptions) {
      super();
      this.router = new SynthRouter(sampleRate, (o?.processorOptions ?? {}) as SynthOptions);
      this.port.onmessage = (e: MessageEvent) => this.router.onMessage(e.data);
    }
    process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
      const out = outputs[0]?.[0];
      if (out) this.router.process(out);
      return true;
    }
  }
  registerProcessor('wsg-synth', WsgSynthProcessor);
}
