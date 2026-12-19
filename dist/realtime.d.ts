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
import type { ServerEvent, SessionOptions } from "./protocol.js";
type EventOf<T extends ServerEvent["type"]> = Extract<ServerEvent, {
    type: T;
}>;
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
export declare class RealtimeSession implements AsyncIterable<ServerEvent> {
    private ws;
    /** The session.started event: the model, languages and audio format of the session. */
    started: SessionStarted;
    private handlers;
    private backlog;
    private waiters;
    private done;
    private closeInfo;
    private lastError;
    private endedEvent;
    private ended;
    private resolveEnded;
    private rejectEnded;
    private constructor();
    /** Opens a session and waits for "session.started" (or the error that refused it). */
    static open(factory: WebSocketFactory, url: string, token: string, session: SessionOptions): Promise<RealtimeSession>;
    /** Listens to one kind of event; returns a function that stops listening. */
    on<T extends ServerEvent["type"]>(type: T, handler: Handler<T>): () => void;
    /** Every event from the server, in order, until the session closes. */
    [Symbol.asyncIterator](): AsyncIterator<ServerEvent>;
    /** 16 kHz mono 16-bit PCM (see startMicrophone and toPcm16). */
    sendAudio(pcm: Int16Array | ArrayBuffer): void;
    /** A text to translate, in a session opened with inputModalities ["text"]. */
    sendText(textContent: string): void;
    /** Ends the current utterance now (required when turnDetection is null). */
    commit(): void;
    /** Finishes the audio sent so far, waits for its results and the close. Resolves with the session's usage. */
    end(): Promise<SessionEnded>;
    /** Closes at once: utterances not answered yet are lost (those already at the model are still charged). */
    close(): void;
    get closed(): boolean;
    private send;
    private dispatch;
    private finish;
    /** How the session closed (null while open). */
    get closeReason(): {
        code: number;
        reason: string;
    } | null;
}
export {};
