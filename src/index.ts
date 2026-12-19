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

import { toBase64 } from "./audio.js";
import { MpimissoError } from "./errors.js";
import type { ApiErrorBody, Lang, Result, RouteInfo, SessionOptions, UnifiedRequest } from "./protocol.js";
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

export type TranslateParams = { sourceLang: Lang; targetLang?: Lang } & ({ textContent: string } | { audio: AudioInput; audioType?: string });
export type TranscribeParams = { sourceLang: Lang; audio: AudioInput; audioType?: string };
export type StreamEvent = { type: "result"; result: Result } | { type: "done" };

export const DEFAULT_BASE_URL = "https://api.withkaya.com";

const env = (name: string): string | undefined => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name];

export class Mpimisso {
  readonly baseURL: string;
  private apiKey?: string;
  private fetcher: typeof fetch;
  private timeoutMs: number;
  private wsFactory?: WebSocketFactory;

  constructor(opts: ClientOptions = {}) {
    this.baseURL = (opts.baseURL ?? env("MPIMISSO_BASE_URL") ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.apiKey = opts.apiKey ?? env("MPIMISSO_API_KEY");
    this.fetcher = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = opts.timeoutMs ?? 60_000;
    this.wsFactory = opts.webSocket;
  }

  // --- HTTP ---------------------------------------------------------------------------------

  /** POST /v1/requests: any request; the API chooses the model. */
  async request(req: Omit<UnifiedRequest, "stream">): Promise<Result> {
    const res = await this.post("/v1/requests", { ...req, stream: false });
    return (await res.json()) as Result;
  }

  /** POST /v1/requests with "stream": the events as they arrive (today: one result, then done). */
  async *stream(req: Omit<UnifiedRequest, "stream">): AsyncGenerator<StreamEvent> {
    const res = await this.post("/v1/requests", { ...req, stream: true });
    if (!res.body) throw new MpimissoError("The answer has no body.", res.status, "network_error");
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buf += value;
      let cut: number;
      while ((cut = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, cut);
        buf = buf.slice(cut + 2);
        const event = block.match(/^event: (.*)$/m)?.[1];
        const data = JSON.parse(block.match(/^data: (.*)$/m)?.[1] ?? "null");
        if (event === "result") yield { type: "result", result: data as Result };
        else if (event === "done") return yield { type: "done" };
        else if (event === "error") throw new MpimissoError(data.error, res.status, data.code, data);
      }
      if (done) return;
    }
  }

  /** Text or speech into another language. */
  async translate(p: TranslateParams): Promise<Result> {
    return this.request({ task: "translate", ...(await withAudio(p)) });
  }

  /** Speech to text, in the spoken language. */
  async transcribe(p: TranscribeParams): Promise<Result> {
    return this.request({ task: "transcribe", ...(await withAudio(p)) });
  }

  /** What the API can do now, and the model that does each thing. */
  async routes(): Promise<RouteInfo[]> {
    const res = await this.call("/v1/routes", { method: "GET" }, false);
    return ((await res.json()) as { routes: RouteInfo[] }).routes;
  }

  /** Credits left on the account. */
  async account(): Promise<{ creditsLeft: number; charsPerCredit: number }> {
    const res = await this.call("/v1/account", { method: "GET" });
    const b = (await res.json()) as { credits_left: number; chars_per_credit: number };
    return { creditsLeft: b.credits_left, charsPerCredit: b.chars_per_credit };
  }

  // --- realtime -----------------------------------------------------------------------------

  readonly realtime = {
    /**
     * A token that opens one realtime session within 60 s. Make it on your server (with the API key) and give it
     * to the browser, which passes it to `connect({ ..., token })`.
     */
    createToken: async (): Promise<{ token: string; expiresAt: number }> => {
      const res = await this.call("/v1/realtime/tokens", { method: "POST" });
      return (await res.json()) as { token: string; expiresAt: number };
    },

    /** Opens a session; resolves once the server has accepted it (`session.started`). */
    connect: async (opts: SessionOptions & { token?: string }): Promise<RealtimeSession> => {
      const { token: given, ...session } = opts;
      const token = given ?? (await this.realtime.createToken()).token;
      const url = this.baseURL.replace(/^http/, "ws") + "/v1/realtime";
      const factory: WebSocketFactory =
        this.wsFactory ??
        ((u, protocols) => {
          if (typeof WebSocket === "undefined") throw new Error("No global WebSocket here: pass the webSocket option.");
          return new WebSocket(u, protocols);
        });
      return RealtimeSession.open(factory, url, token, session);
    },
  };

  // --- plumbing -----------------------------------------------------------------------------

  private post(path: string, body: unknown) {
    return this.call(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }

  private async call(path: string, init: RequestInit, auth = true): Promise<Response> {
    if (auth && !this.apiKey) throw new Error("This call needs an API key (apiKey or MPIMISSO_API_KEY).");
    const headers = new Headers(init.headers);
    if (auth) headers.set("Authorization", `Bearer ${this.apiKey}`);
    let res: Response;
    try {
      res = await this.fetcher(this.baseURL + path, { ...init, headers, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (e) {
      throw new MpimissoError(`Could not reach the API: ${(e as Error).message}`, 0, "network_error");
    }
    if (res.ok) return res;
    const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
    throw new MpimissoError(body?.error ?? `HTTP ${res.status}`, res.status, body?.code ?? "internal_error", body);
  }
}

/** The params as a request body: audio given as bytes or a Blob becomes base64. */
async function withAudio(p: TranslateParams | TranscribeParams): Promise<Omit<UnifiedRequest, "task">> {
  if (!("audio" in p) || typeof p.audio === "string") return p as Omit<UnifiedRequest, "task">;
  const audioType = p.audioType ?? (typeof Blob !== "undefined" && p.audio instanceof Blob ? p.audio.type || undefined : undefined);
  return { ...p, audio: await toBase64(p.audio), ...(audioType ? { audioType } : {}) };
}
