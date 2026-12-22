/**
 * Mpimisso realtime transcription as the speech-to-text of a LiveKit agent (Node.js, @livekit/agents).
 *
 *   import { MpimissoSTT } from "@amadatalab/mpimisso-sdk/livekit";
 *   const session = new voice.AgentSession({ stt: new MpimissoSTT({ language: "xch" }), llm, tts, vad });
 *
 * A separate entry point: @livekit/agents and @livekit/rtc-node are optional peer dependencies, needed only here.
 */

import {
  type APIConnectOptions,
  APIConnectionError,
  APIError,
  APIStatusError,
  type AudioBuffer,
  AudioByteStream,
  asLanguageCode,
  log,
  mergeFrames,
  stt,
} from "@livekit/agents";
import type { AudioFrame } from "@livekit/rtc-node";
import { MpimissoError } from "./errors.js";
import { Mpimisso, type ClientOptions } from "./index.js";
import { CLOSE, REALTIME_AUDIO, type ErrorCode, type ServerEvent } from "./protocol.js";
import type { RealtimeSession } from "./realtime.js";

/** The languages of realtime transcription: Changana and Portuguese. */
export type MpimissoSTTLanguage = "xch" | "pt";

export interface MpimissoSTTOptions extends ClientOptions {
  /** The language spoken. */
  language: MpimissoSTTLanguage;
  /** Silence that ends an utterance, 200 to 5000 ms (default 700). */
  silenceMs?: number;
  /** How loud speech is, 0 to 1 of full scale (default 0.015). Raise it for noisy audio. */
  threshold?: number;
  /** A client to use instead of making one from apiKey, baseURL... */
  client?: Mpimisso;
}

/** Audio goes up in messages of 50 ms. */
const SEND_SAMPLES = REALTIME_AUDIO.sampleRate / 20;
/** No audio for this long (a muted microphone sends none): the utterance in progress is over. */
const GAP_MS = 1_000;
/** While there is no audio, a message this often keeps the session open. */
const KEEPALIVE_MS = 20_000;

/** Codes that a new attempt can fix; any other refusal is final. */
const RETRYABLE: ReadonlySet<ErrorCode | "network_error"> = new Set([
  "network_error", "rate_limited", "model_unavailable", "session_timeout", "internal_error",
] as const);

export class MpimissoSTT extends stt.STT {
  label = "mpimisso.STT";
  private client: Mpimisso;
  private opts: MpimissoSTTOptions;
  private servedBy = "mpimisso-transcribe";

  constructor(opts: MpimissoSTTOptions) {
    // manualFlush: LiveKit asks for the final text as soon as its own turn detection ends the turn
    super({ streaming: true, interimResults: true, manualFlush: true, alignedTranscript: false });
    if (opts.language !== "xch" && opts.language !== "pt") throw new Error('language must be "xch" (Changana) or "pt" (Portuguese).');
    if (!opts.client && !(opts.apiKey ?? process.env.MPIMISSO_API_KEY)) throw new Error("MpimissoSTT needs an API key (apiKey or MPIMISSO_API_KEY).");
    this.opts = opts;
    this.client = opts.client ?? new Mpimisso(opts);
  }

  /** The model that serves it (known once a session or request was answered: the API chooses it). */
  override get model(): string {
    return this.servedBy;
  }

  override get provider(): string {
    return "Mpimisso";
  }

  override stream(options?: { connOptions?: APIConnectOptions }): MpimissoSpeechStream {
    const { language, silenceMs, threshold } = this.opts;
    const open = async () => {
      const session = await this.client.realtime.connect({
        task: "transcribe",
        sourceLang: language,
        turnDetection: { type: "silence", ...(silenceMs !== undefined ? { silenceMs } : {}), ...(threshold !== undefined ? { threshold } : {}) },
      });
      this.servedBy = session.started.model;
      return session;
    };
    return new MpimissoSpeechStream(this, language, open, options?.connOptions);
  }

  /** One recording (0.5 to 30 s), over HTTP. */
  protected override async _recognize(buffer: AudioBuffer, abortSignal?: AbortSignal): Promise<stt.SpeechEvent> {
    abortSignal?.throwIfAborted();
    const frame = mergeFrames(buffer);
    const { language } = this.opts;
    try {
      const r = await this.client.transcribe({ sourceLang: language, audio: wav(frame), audioType: "audio/wav" });
      this.servedBy = r.model;
      return {
        type: stt.SpeechEventType.FINAL_TRANSCRIPT,
        requestId: r.id,
        alternatives: [{ language: asLanguageCode(language), text: r.text, startTime: 0, endTime: frame.samplesPerChannel / frame.sampleRate, confidence: r.confidence ?? 0 }],
      };
    } catch (e) {
      throw toApiError(e);
    }
  }
}

/** One live transcription: a realtime session, reopened by LiveKit's retries if it drops. */
export class MpimissoSpeechStream extends stt.SpeechStream {
  label = "mpimisso.SpeechStream";
  private speaking = false;
  /** Utterances heard whose final text has not come, with their times in the session's audio. */
  private open = new Map<number, { startMs: number; endMs: number; endedAt?: number }>();

  constructor(
    parent: MpimissoSTT,
    private language: MpimissoSTTLanguage,
    private openSession: () => Promise<RealtimeSession>,
    connOptions?: APIConnectOptions,
  ) {
    super(parent, REALTIME_AUDIO.sampleRate, connOptions);
  }

  /** One session, from its start to its close. Throwing makes LiveKit try again (or give up, if not retryable). */
  protected async run(): Promise<void> {
    const session = await this.connect();
    if (!session) return;
    const over = new AbortController(); // stops reading the input: the next session must get what comes after
    const close = () => session.close();
    this.abortSignal.addEventListener("abort", close, { once: true });
    let sendError: unknown;
    const sending = this.sendAudio(session, over.signal).catch(e => {
      if (over.signal.aborted || session.closed) return;
      sendError = e;
      session.close();
    });
    let finished = false;
    try {
      for await (const ev of session) {
        if (ev.type === "session.ended") finished = true;
        else this.onEvent(ev);
      }
    } finally {
      over.abort();
      this.abortSignal.removeEventListener("abort", close);
      await sending;
      // utterances that will not get a text any more
      this.open.clear();
      this.endSpeech(Date.now());
    }
    if (sendError) throw sendError;
    if (finished || this.abortSignal.aborted) return;
    const { code, reason } = session.closeReason ?? { code: 0, reason: "" };
    const final = code === CLOSE.badRequest || code === CLOSE.insufficientCredits;
    throw new APIConnectionError({ message: `The Mpimisso session closed (${code} ${reason}).`, options: { retryable: !final } });
  }

  /** Opens the session; null if the stream was closed meanwhile. LiveKit keeps the audio that arrives while it opens. */
  private async connect(): Promise<RealtimeSession | null> {
    const signal = this.abortSignal;
    if (signal.aborted) return null;
    const opening = this.openSession();
    let onAbort!: () => void;
    const aborted = new Promise<null>(r => signal.addEventListener("abort", (onAbort = () => r(null)), { once: true }));
    try {
      const session = await Promise.race([opening, aborted]);
      if (!session) opening.then(s => s.close(), () => {});
      return session;
    } catch (e) {
      throw toApiError(e);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  private async sendAudio(session: RealtimeSession, signal: AbortSignal): Promise<void> {
    const chunks = new AudioByteStream(REALTIME_AUDIO.sampleRate, REALTIME_AUDIO.channels, SEND_SAMPLES);
    const send = (frames: AudioFrame[]) => frames.forEach(f => session.sendAudio(f.data));
    const commit = () => {
      send(chunks.flush());
      session.commit(); // without speech in progress it does nothing
    };

    let lastAudio = Date.now();
    let lastCommit = 0;
    const idle = setInterval(() => {
      if (session.closed) return;
      const now = Date.now();
      if (now - lastAudio < GAP_MS) return;
      if (lastCommit < lastAudio || now - lastCommit >= KEEPALIVE_MS) {
        lastCommit = now;
        commit();
      }
    }, GAP_MS / 4);

    try {
      for (;;) {
        const { value, done } = await this.input.next({ signal });
        if (signal.aborted || session.closed) return;
        if (done) break;
        if (value === stt.SpeechStream.FLUSH_SENTINEL) {
          commit();
          continue;
        }
        const frame = value as AudioFrame;
        if (frame.channels !== 1) throw new Error(`MpimissoSTT takes mono audio, not ${frame.channels} channels.`);
        lastAudio = Date.now();
        send(chunks.write(frame.data));
      }
      send(chunks.flush());
      session.end().catch(() => {}); // the last texts, then the close: run() reads them
    } finally {
      clearInterval(idle);
    }
  }

  private onEvent(ev: ServerEvent): void {
    switch (ev.type) {
      case "speech.started":
        this.open.set(ev.segmentId, { startMs: ev.audioStartMs, endMs: ev.audioStartMs });
        if (!this.speaking) {
          this.speaking = true;
          this.emit({ type: stt.SpeechEventType.START_OF_SPEECH });
        }
        break;
      case "speech.stopped": {
        const u = this.open.get(ev.segmentId);
        if (u) (u.endMs = ev.audioEndMs), (u.endedAt = Date.now());
        break;
      }
      case "transcript.partial":
        if (ev.text) this.emit({ type: stt.SpeechEventType.INTERIM_TRANSCRIPT, alternatives: [this.speech(ev.segmentId, ev.text, 0)] });
        break;
      case "result": {
        const endedAt = this.open.get(ev.segmentId)?.endedAt;
        if (ev.text) {
          this.emit({ type: stt.SpeechEventType.FINAL_TRANSCRIPT, requestId: ev.id, speechEndTime: endedAt, alternatives: [this.speech(ev.segmentId, ev.text, ev.confidence ?? 0)] });
        }
        this.emit({ type: stt.SpeechEventType.RECOGNITION_USAGE, requestId: ev.id, recognitionUsage: { audioDuration: ev.usage.audioSeconds ?? 0 } });
        this.settle(ev.segmentId);
        break;
      }
      case "error":
        // one utterance failed: the session goes on. If the session itself failed, it closes and run() throws.
        log().warn({ stt: this.label, code: ev.code, segmentId: ev.segmentId }, `Mpimisso: ${ev.error}`);
        if (ev.segmentId !== undefined) this.settle(ev.segmentId);
        break;
    }
  }

  /** An utterance is done. LiveKit takes END_OF_SPEECH as "the text is complete", so it waits for every open one. */
  private settle(segmentId: number): void {
    const endedAt = this.open.get(segmentId)?.endedAt;
    this.open.delete(segmentId);
    if (!this.open.size) this.endSpeech(endedAt ?? Date.now());
  }

  private endSpeech(at: number): void {
    if (!this.speaking) return;
    this.speaking = false;
    this.emit({ type: stt.SpeechEventType.END_OF_SPEECH, speechEndTime: at });
  }

  private speech(segmentId: number, text: string, confidence: number): stt.SpeechData {
    const { startMs = 0, endMs = 0 } = this.open.get(segmentId) ?? {};
    const at = (ms: number) => this.startTimeOffset + ms / 1000;
    return { language: asLanguageCode(this.language), text, startTime: at(startMs), endTime: at(endMs), confidence };
  }

  private emit(ev: stt.SpeechEvent): void {
    if (!this.queue.closed) this.queue.put(ev);
  }
}

/** Our errors as LiveKit's, which say whether to try again. */
function toApiError(e: unknown): unknown {
  if (!(e instanceof MpimissoError)) return e;
  const options = { body: e.body, retryable: RETRYABLE.has(e.code) };
  if (e.status) {
    return new APIStatusError({ message: e.message, options: { ...options, statusCode: e.status, ...(e.retryAfter !== undefined ? { retryAfterMs: e.retryAfter * 1000 } : {}) } });
  }
  return e.code === "network_error" ? new APIConnectionError({ message: e.message }) : new APIError(e.message, options);
}

function wav(frame: AudioFrame): Uint8Array {
  const { data, sampleRate, channels } = frame;
  const out = new Uint8Array(44 + data.byteLength);
  const v = new DataView(out.buffer);
  const ascii = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, "RIFF");
  v.setUint32(4, 36 + data.byteLength, true);
  ascii(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * channels * 2, true);
  v.setUint16(32, channels * 2, true);
  v.setUint16(34, 16, true);
  ascii(36, "data");
  v.setUint32(40, data.byteLength, true);
  out.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), 44);
  return out;
}
