/**
 * The wire protocol of the Mpimisso API: the unified request, its result, and the realtime (WebSocket) events.
 *
 * One source of truth for the SDK (this package) and the API's router (built on these same types), so the two
 * cannot drift. The client never names a model: the router serves every request with the latest live model for
 * its task, input and output modalities, languages and delivery.
 *
 * Transports:
 *   POST /v1/requests            a UnifiedRequest, answered with a Result (JSON) or, with "stream": true, with
 *                                server-sent events ("result", then "done")
 *   GET  /v1/realtime            WebSocket: a session that takes audio as it is spoken (or text) and sends
 *                                results as they are ready; see ClientEvent and ServerEvent
 *   POST /v1/realtime/tokens     a short-lived token for opening a realtime session from a browser
 *   GET  /v1/routes              what the API can do now (task, modalities, languages, delivery)
 */

export type Lang = "xch" | "pt" | "en";
export type Task = "translate" | "transcribe";
export type Modality = "text" | "audio";
/** "standard": the best quality, one answer per request. "realtime": results while the input is still arriving. */
export type Delivery = "standard" | "realtime";

/** What to do, without the content: the part of a request the router chooses a model from. */
export interface RouteOptions {
  task: Task;
  /** Input language. Required for now (no language detection yet). */
  sourceLang?: Lang;
  /** Output language. A transcription is in the source language; without it, Changana <-> Portuguese. English input needs it. */
  targetLang?: Lang;
  /** Default: from the content ("textContent" -> text, "audio" -> audio); in a realtime session, audio. */
  inputModalities?: Modality[];
  /** Default: ["text"]. */
  outputModalities?: Modality[];
  /** Default: "standard" over HTTP, "realtime" over WebSocket. */
  delivery?: Delivery;
}

/** POST /v1/requests */
export interface UnifiedRequest extends RouteOptions {
  /** Text to translate (up to MAX_TEXT_CHARS characters). */
  textContent?: string;
  /** Speech: base64 or a data URL ("data:audio/webm;base64,..."), 0.5 to 30 seconds, in any common format. */
  audio?: string;
  /** MIME type of the audio, e.g. "audio/wav" (optional: the server detects the format). */
  audioType?: string;
  /** Answer with server-sent events instead of one JSON body. */
  stream?: boolean;
}

export interface Usage {
  /** Characters charged: the text sent, or the transcription of the speech. */
  chars: number;
  audioSeconds?: number;
  credits: number;
}

/** The answer to a request (HTTP) or to one utterance or text of a realtime session. */
export interface Result {
  id: string;
  task: Task;
  sourceLang: Lang;
  targetLang: Lang;
  /** The model that served it (for information: the router chooses it). */
  model: string;
  /** The output text, in targetLang: the translation, or the transcription when the task is "transcribe". */
  text: string;
  /** What was heard, in sourceLang, when speech was translated. */
  transcription?: string;
  /** Confidence of `text`, 0 to 1. */
  confidence: number | null;
  usage: Usage;
  creditsLeft: number;
}

export type ErrorCode =
  | "invalid_request"
  | "invalid_api_key"
  | "invalid_task"
  | "source_lang_required"
  | "invalid_lang"
  | "invalid_target"
  | "target_needed"
  | "english_text_only" // no longer sent since speech is heard in English too; kept for older clients
  | "unsupported_modalities"
  | "lang_not_supported"
  | "route_not_live"
  | "use_realtime"
  | "text_too_long"
  | "audio_too_large"
  | "invalid_audio"
  | "insufficient_credits"
  | "rate_limited"
  | "model_unavailable"
  | "session_timeout"
  | "not_found"
  | "method_not_allowed"
  | "internal_error";

/** The body of every HTTP error (and the "error" realtime event, with "type"). */
export interface ApiErrorBody {
  error: string;
  code: ErrorCode;
  [extra: string]: unknown;
}

/** One entry of GET /v1/routes: something the API can do, and the model that does it now. */
export interface RouteInfo {
  task: Task;
  input: Modality;
  output: Modality[];
  delivery: Delivery;
  sourceLangs: Lang[];
  targetLangs: Lang[];
  /** Partial results while the speech is still arriving (realtime only). */
  partials: boolean;
  model: string;
}

// ------------------------------------------------------------------------------------------------
// Realtime (WebSocket /v1/realtime)
// ------------------------------------------------------------------------------------------------

/** The subprotocol of the realtime API; a token is sent as a second one: `mpimisso.token.<token>`. */
export const REALTIME_PROTOCOL = "mpimisso.v1";
export const TOKEN_PROTOCOL_PREFIX = "mpimisso.token.";

/** Audio of a realtime session, sent as binary WebSocket messages: 16-bit little-endian PCM, mono, 16 kHz. */
export const REALTIME_AUDIO = { encoding: "pcm_s16le", sampleRate: 16000, channels: 1 } as const;

/**
 * Where an utterance ends. "silence": the server ends it after `silenceMs` of silence (an energy threshold:
 * fine for a microphone, not for noisy audio). null: the client ends each utterance with "input.audio.commit".
 */
export type TurnDetection = { type: "silence"; silenceMs?: number; threshold?: number } | null;

export interface SessionOptions extends RouteOptions {
  turnDetection?: TurnDetection;
}

/** Messages from the client (JSON text frames; audio goes in binary frames). */
export type ClientEvent =
  /** First message of every session. */
  | { type: "session.start"; session: SessionOptions }
  /** A text to translate (a session whose input is text). */
  | { type: "input.text"; textContent: string }
  /** End of the current utterance (needed when turnDetection is null; allowed always). */
  | { type: "input.audio.commit" }
  /** Finish the audio received so far, send its results, then close. */
  | { type: "session.end" };

/** Messages from the server (JSON text frames). */
export type ServerEvent =
  | {
      type: "session.started";
      sessionId: string;
      task: Task;
      sourceLang: Lang;
      targetLang: Lang;
      model: string;
      partials: boolean;
      audio: typeof REALTIME_AUDIO;
      turnDetection: TurnDetection;
    }
  /** The server heard speech start (turnDetection "silence"). */
  | { type: "speech.started"; segmentId: number; audioStartMs: number }
  /** An utterance ended (silence, commit, or 30 s reached) and goes to the model. */
  | { type: "speech.stopped"; segmentId: number; audioEndMs: number }
  /** Text so far of an utterance that is still being spoken (models with partials only). */
  | { type: "transcript.partial"; segmentId: number; text: string }
  /**
   * Translation so far of an utterance that is still being spoken (task "translate", models with partials): the
   * translation is written while the person speaks. `committed` never changes (every later partial and the result
   * start with it), `tentative` may still change; `text` is both; `transcription`: the words heard so far.
   */
  | { type: "translation.partial"; segmentId: number; text: string; committed: string; tentative: string; transcription: string }
  | ({ type: "result"; segmentId: number } & Result)
  | ({ type: "error"; segmentId?: number } & ApiErrorBody)
  | { type: "session.ended"; usage: Usage; creditsLeft: number | null };

/** Close codes of a realtime session (besides 1000, normal end). */
export const CLOSE = {
  badRequest: 4400,
  insufficientCredits: 4402,
  timeout: 4408,
  internal: 4500,
} as const;

export const MAX_TEXT_CHARS = 500;
/** The longest utterance the speech models take; longer speech is cut there. */
export const MAX_AUDIO_SECONDS = 30;
