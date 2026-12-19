/**
 * Audio helpers: base64 for HTTP requests, and 16 kHz 16-bit PCM for realtime sessions.
 */

import { REALTIME_AUDIO } from "./protocol.js";

/** Bytes, a Blob/File or an ArrayBuffer, as base64 (for UnifiedRequest.audio). */
export async function toBase64(audio: Blob | ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = audio instanceof Uint8Array ? audio : new Uint8Array(audio instanceof ArrayBuffer ? audio : await audio.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * Float samples (-1..1, mono) at `sampleRate` as the PCM of a realtime session: 16 kHz, 16-bit. Downsampling
 * averages the samples of each output sample (a box filter: enough for speech from a microphone).
 */
export function toPcm16(samples: Float32Array, sampleRate: number): Int16Array {
  const target = REALTIME_AUDIO.sampleRate;
  const ratio = sampleRate / target;
  const n = Math.floor(samples.length / ratio);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.max(a + 1, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b; j++) s += samples[j] ?? 0;
    const v = Math.max(-1, Math.min(1, s / (b - a)));
    out[i] = Math.round(v < 0 ? v * 0x8000 : v * 0x7fff);
  }
  return out;
}

export interface Microphone {
  stop(): Promise<void>;
}

// an AudioWorklet that hands the microphone's samples to the page in blocks of ~100 ms
const WORKLET = `
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = []; this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      this.buf.push(ch.slice());
      this.n += ch.length;
      if (this.n >= sampleRate / 10) {
        const out = new Float32Array(this.n);
        let o = 0;
        for (const b of this.buf) { out.set(b, o); o += b.length; }
        this.port.postMessage(out, [out.buffer]);
        this.buf = []; this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor("mpimisso-tap", Tap);
`;

/**
 * Browser only: records the microphone and calls `onPcm` with 16 kHz 16-bit PCM about every 100 ms, e.g.
 * `startMicrophone(pcm => session.sendAudio(pcm))`. Asks for the microphone permission.
 */
export async function startMicrophone(onPcm: (pcm: Int16Array) => void): Promise<Microphone> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const ctx = new AudioContext();
  const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
  try {
    await ctx.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const source = ctx.createMediaStreamSource(stream);
  const tap = new AudioWorkletNode(ctx, "mpimisso-tap");
  tap.port.onmessage = (e: MessageEvent<Float32Array>) => onPcm(toPcm16(e.data, ctx.sampleRate));
  source.connect(tap);
  return {
    async stop() {
      source.disconnect();
      tap.port.onmessage = null;
      stream.getTracks().forEach(t => t.stop());
      await ctx.close();
    },
  };
}
