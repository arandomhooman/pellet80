// Dedicated real-time AudioWorklet processor for Namco WSG synthesis (runs off the main thread).
// Loaded via `import wsgWorkletUrl from './wsg-worklet.ts?worker&url'` so Vite bundles it into a standalone asset.
import { WsgSynthCore, type WsgRegTuple } from './board/worklet-core.ts';

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: AudioWorkletNodeOptions);
}
declare function registerProcessor(
  name: string,
  processorCtor: new (options?: AudioWorkletNodeOptions) => AudioWorkletProcessor,
): void;
declare const sampleRate: number;

type Msg = 'flush' | { type: 'waves'; waves: readonly (readonly number[])[] } | WsgRegTuple;

class WsgSynthProcessor extends AudioWorkletProcessor {
  private readonly core: WsgSynthCore;
  constructor(o?: AudioWorkletNodeOptions) {
    super();
    const p = (o?.processorOptions ?? {}) as {
      cushion?: number;
      max?: number;
      waves?: readonly (readonly number[])[] | null;
    };
    this.core = new WsgSynthCore(sampleRate, p.cushion ?? 4, p.max ?? 9, p.waves);
    this.port.onmessage = (e: MessageEvent<Msg>) => {
      const d = e.data;
      if (d === 'flush') this.core.flush();
      else if (Array.isArray(d)) this.core.pushFrame(d as WsgRegTuple);
      else if (d && typeof d === 'object' && 'type' in d && d.type === 'waves') this.core.setWaves(d.waves);
    };
  }
  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]?.[0];
    if (out) this.core.process(out);
    return true;
  }
}

registerProcessor('wsg-synth', WsgSynthProcessor);
