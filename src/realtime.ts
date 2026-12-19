/**
 * A realtime session (WebSocket /v1/realtime): send speech as it is spoken, get a result per utterance.
 *
 *   const session = await client.realtime.connect({ task: "translate", sourceLang: "xch" });
 *   session.on("result", r => console.log(r.transcription, "->", r.text));
 *   const mic = await startMicrophone(pcm => session.sendAudio(pcm));
 *   ...
 *   await mic.stop();
 *   const { usage } = await session.end();
 */

import { MpimissoError } from "./errors.js";
import type { ClientEvent, ServerEvent, SessionOptions } from "./protocol.js";
import { REALTIME_PROTOCOL, TOKEN_PROTOCOL_PREFIX } from "./protocol.js";

type EventOf<T extends ServerEvent["type"]> = Extract<ServerEvent, { type: T }>;
export type SessionStarted = EventOf<"session.started">;
export type SessionEnded = EventOf<"session.ended">;
export type RealtimeResult = EventOf<"result">;

type Handler<T extends ServerEvent["type"]> = (ev: EventOf<T>) => void;

export interface WebSocketLike {
  binaryType: string;
  readyState: number;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (ev: any) => void): void;
}
export type WebSocketFactory = (url: string, protocols: string[]) => WebSocketLike;

export class RealtimeSession implements AsyncIterable<ServerEvent> {
  /** The session.started event: the model, languages and audio format of the session. */
  started!: SessionStarted;
  private handlers = new Map<string, Set<(ev: ServerEvent) => void>>();
  private backlog: ServerEvent[] = [];
  private waiters: Array<(r: IteratorResult<ServerEvent>) => void> = [];
  private done = false;
  private closeInfo: { code: number; reason: string } | null = null;
  private lastError: EventOf<"error"> | null = null;
  private endedEvent: SessionEnded | null = null;
  private ended: Promise<SessionEnded>;
  private resolveEnded!: (e: SessionEnded) => void;
  private rejectEnded!: (e: unknown) => void;

  private constructor(private ws: WebSocketLike) {
    this.ended = new Promise((res, rej) => ((this.resolveEnded = res), (this.rejectEnded = rej)));
    this.ended.catch(() => {}); // rejected only for whoever awaits end()
  }

  /** Opens a session and waits for "session.started" (or the error that refused it). */
  static open(factory: WebSocketFactory, url: string, token: string, session: SessionOptions): Promise<RealtimeSession> {
    const ws = factory(url, [REALTIME_PROTOCOL, TOKEN_PROTOCOL_PREFIX + token]);
    ws.binaryType = "arraybuffer";
    const s = new RealtimeSession(ws);
    return new Promise((resolve, reject) => {
      let opened = false;
      ws.addEventListener("open", () => s.send({ type: "session.start", session }));
      ws.addEventListener("message", (m: { data: unknown }) => {
        if (typeof m.data !== "string") return;
        let ev: ServerEvent;
        try {
          ev = JSON.parse(m.data);
        } catch {
          return;
        }
        if (!opened && ev.type === "session.started") {
          opened = true;
          s.started = ev;
          resolve(s);
        } else if (!opened && ev.type === "error") {
          reject(new MpimissoError(ev.error, 0, ev.code, ev));
        }
        s.dispatch(ev);
      });
      ws.addEventListener("close", (c: { code: number; reason: string }) => {
        if (!opened) reject(new MpimissoError(`The realtime session was refused (${c.code} ${c.reason || "no reason"}).`, 0, "network_error"));
        s.finish(c.code, c.reason);
      });
      ws.addEventListener("error", () => {
        if (!opened) reject(new MpimissoError("Could not open the realtime session.", 0, "network_error"));
      });
    });
  }

  /** Listens to one kind of event; returns a function that stops listening. */
  on<T extends ServerEvent["type"]>(type: T, handler: Handler<T>): () => void {
    const set = this.handlers.get(type) ?? new Set();
    set.add(handler as (ev: ServerEvent) => void);
    this.handlers.set(type, set);
    return () => set.delete(handler as (ev: ServerEvent) => void);
  }

  /** Every event from the server, in order, until the session closes. */
  [Symbol.asyncIterator](): AsyncIterator<ServerEvent> {
    return {
      next: () => {
        const ev = this.backlog.shift();
        if (ev) return Promise.resolve({ value: ev, done: false });
        if (this.done) return Promise.resolve({ value: undefined, done: true });
        return new Promise(r => this.waiters.push(r));
      },
    };
  }

  /** 16 kHz mono 16-bit PCM (see startMicrophone and toPcm16). */
  sendAudio(pcm: Int16Array | ArrayBuffer): void {
    if (this.done) throw new MpimissoError("The realtime session is closed.", 0, "network_error");
    this.ws.send(pcm instanceof Int16Array ? pcm.slice().buffer : pcm);
  }

  /** A text to translate, in a session opened with inputModalities ["text"]. */
  sendText(textContent: string): void {
    this.send({ type: "input.text", textContent });
  }

  /** Ends the current utterance now (required when turnDetection is null). */
  commit(): void {
    this.send({ type: "input.audio.commit" });
  }

  /** Finishes the audio sent so far, waits for its results and the close. Resolves with the session's usage. */
  end(): Promise<SessionEnded> {
    if (!this.done) this.send({ type: "session.end" });
    return this.ended;
  }

  /** Closes at once: utterances not answered yet are lost (those already at the model are still charged). */
  close(): void {
    try {
      this.ws.close(1000, "client closed");
    } catch {
      /* already closed */
    }
  }

  get closed(): boolean {
    return this.done;
  }

  private send(ev: ClientEvent) {
    if (this.done) throw new MpimissoError("The realtime session is closed.", 0, "network_error");
    this.ws.send(JSON.stringify(ev));
  }

  private dispatch(ev: ServerEvent) {
    if (ev.type === "error") this.lastError = ev;
    if (ev.type === "session.ended") this.endedEvent = ev;
    this.handlers.get(ev.type)?.forEach(h => h(ev));
    const w = this.waiters.shift();
    if (w) w({ value: ev, done: false });
    else this.backlog.push(ev);
  }

  private finish(code: number, reason: string) {
    if (this.done) return;
    this.done = true;
    this.closeInfo = { code, reason };
    const err = this.lastError;
    if (this.endedEvent) this.resolveEnded(this.endedEvent);
    else this.rejectEnded(
      err && code !== 1000
        ? new MpimissoError(err.error, 0, err.code, err, err.segmentId)
        : new MpimissoError(`The realtime session closed (${code} ${reason}).`, 0, "network_error"),
    );
    for (const w of this.waiters.splice(0)) w({ value: undefined, done: true });
  }

  /** How the session closed (null while open). */
  get closeReason() {
    return this.closeInfo;
  }
}
