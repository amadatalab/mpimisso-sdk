/**
 * Audio helpers: base64 for HTTP requests, and 16 kHz 16-bit PCM for realtime sessions.
 */
/** Bytes, a Blob/File or an ArrayBuffer, as base64 (for UnifiedRequest.audio). */
export declare function toBase64(audio: Blob | ArrayBuffer | Uint8Array): Promise<string>;
/**
 * Float samples (-1..1, mono) at `sampleRate` as the PCM of a realtime session: 16 kHz, 16-bit. Downsampling
 * averages the samples of each output sample (a box filter: enough for speech from a microphone).
 */
export declare function toPcm16(samples: Float32Array, sampleRate: number): Int16Array;
export interface Microphone {
    stop(): Promise<void>;
}
/**
 * Browser only: records the microphone and calls `onPcm` with 16 kHz 16-bit PCM about every 100 ms, e.g.
 * `startMicrophone(pcm => session.sendAudio(pcm))`. Asks for the microphone permission.
 */
export declare function startMicrophone(onPcm: (pcm: Int16Array) => void): Promise<Microphone>;
