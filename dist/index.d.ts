/**
 * Mpimisso SDK: Changana, Portuguese and English translation and transcription.
 *
 * You say what you want (task, languages, text or speech); the API serves it with its latest model.
 *
 *   import { Mpimisso } from "@amadatalab/mpimisso-sdk";
 *   const client = new Mpimisso({ apiKey: process.env.MPIMISSO_API_KEY });
 *
 *   const r = await client.translate({ sourceLang: "pt", targetLang: "xch", textContent: "Bom dia" });
 *   const t = await client.transcribe({ sourceLang: "xch", audio: file });   // a Blob, bytes or base64
 *   const session = await client.realtime.connect({ task: "translate", sourceLang: "xch" });
 */
import type { Lang, Result, RouteInfo, SessionOptions, UnifiedRequest } from "./protocol.js";
import { RealtimeSession, type WebSocketFactory } from "./realtime.js";
export * from "./protocol.js";
export { MpimissoError } from "./errors.js";
export { startMicrophone, toBase64, toPcm16, type Microphone } from "./audio.js";
export { RealtimeSession, type RealtimeResult, type SessionEnded, type SessionStarted, type WebSocketFactory, type WebSocketLike } from "./realtime.js";
export interface ClientOptions {
    /** An API key (xch_...). Server-side only: in a browser, use `realtimeToken` from your own server instead. */
    apiKey?: string;
    /** The API's origin (default: MPIMISSO_BASE_URL, or https://api.withkaya.com). */
    baseURL?: string;
    fetch?: typeof fetch;
    /** How to open a WebSocket (default: the global WebSocket). */
    webSocket?: WebSocketFactory;
    /** Milliseconds before an HTTP request is given up (default 60 s). */
    timeoutMs?: number;
}
/** Audio as base64 (or a data URL), raw bytes, or a Blob/File. */
export type AudioInput = string | Blob | ArrayBuffer | Uint8Array;
export type TranslateParams = {
    sourceLang: Lang;
    targetLang?: Lang;
} & ({
    textContent: string;
} | {
    audio: AudioInput;
    audioType?: string;
});
export type TranscribeParams = {
    sourceLang: Lang;
    audio: AudioInput;
    audioType?: string;
};
export type StreamEvent = {
    type: "result";
    result: Result;
} | {
    type: "done";
};
export declare const DEFAULT_BASE_URL = "https://api.withkaya.com";
export declare class Mpimisso {
    readonly baseURL: string;
    private apiKey?;
    private fetcher;
    private timeoutMs;
    private wsFactory?;
    constructor(opts?: ClientOptions);
    /** POST /v1/requests: any request; the API chooses the model. */
    request(req: Omit<UnifiedRequest, "stream">): Promise<Result>;
    /** POST /v1/requests with "stream": the events as they arrive (today: one result, then done). */
    stream(req: Omit<UnifiedRequest, "stream">): AsyncGenerator<StreamEvent>;
    /** Text or speech into another language. */
    translate(p: TranslateParams): Promise<Result>;
    /** Speech to text, in the spoken language. */
    transcribe(p: TranscribeParams): Promise<Result>;
    /** What the API can do now, and the model that does each thing. */
    routes(): Promise<RouteInfo[]>;
    /** Credits left on the account. */
    account(): Promise<{
        creditsLeft: number;
        charsPerCredit: number;
    }>;
    readonly realtime: {
        /**
         * A token that opens one realtime session within 60 s. Make it on your server (with the API key) and give it
         * to the browser, which passes it to `connect({ ..., token })`.
         */
        createToken: () => Promise<{
            token: string;
            expiresAt: number;
        }>;
        /** Opens a session; resolves once the server has accepted it (`session.started`). */
        connect: (opts: SessionOptions & {
            token?: string;
        }) => Promise<RealtimeSession>;
    };
    private post;
    private call;
}
