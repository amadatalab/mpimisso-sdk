/**
 * Mpimisso realtime transcription as the speech-to-text of a LiveKit agent (Node.js, @livekit/agents).
 *
 *   import { MpimissoSTT } from "@amadatalab/mpimisso-sdk/livekit";
 *   const session = new voice.AgentSession({ stt: new MpimissoSTT({ language: "xch" }), llm, tts, vad });
 *
 * A separate entry point: @livekit/agents and @livekit/rtc-node are optional peer dependencies, needed only here.
 */
import { type APIConnectOptions, type AudioBuffer, stt } from "@livekit/agents";
import { Mpimisso, type ClientOptions } from "./index.js";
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
export declare class MpimissoSTT extends stt.STT {
    label: string;
    private client;
    private opts;
    private servedBy;
    constructor(opts: MpimissoSTTOptions);
    /** The model that serves it (known once a session or request was answered: the API chooses it). */
    get model(): string;
    get provider(): string;
    stream(options?: {
        connOptions?: APIConnectOptions;
    }): MpimissoSpeechStream;
    /** One recording (0.5 to 30 s), over HTTP. */
    protected _recognize(buffer: AudioBuffer, abortSignal?: AbortSignal): Promise<stt.SpeechEvent>;
}
/** One live transcription: a realtime session, reopened by LiveKit's retries if it drops. */
export declare class MpimissoSpeechStream extends stt.SpeechStream {
    private language;
    private openSession;
    label: string;
    private speaking;
    /** Utterances heard whose final text has not come, with their times in the session's audio. */
    private open;
    constructor(parent: MpimissoSTT, language: MpimissoSTTLanguage, openSession: () => Promise<RealtimeSession>, connOptions?: APIConnectOptions);
    /** One session, from its start to its close. Throwing makes LiveKit try again (or give up, if not retryable). */
    protected run(): Promise<void>;
    /** Opens the session; null if the stream was closed meanwhile. LiveKit keeps the audio that arrives while it opens. */
    private connect;
    private sendAudio;
    private onEvent;
    /** An utterance is done. LiveKit takes END_OF_SPEECH as "the text is complete", so it waits for every open one. */
    private settle;
    private endSpeech;
    private speech;
    private emit;
}
