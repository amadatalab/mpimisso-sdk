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
import { RealtimeSession } from "./realtime.js";
export * from "./protocol.js";
export { MpimissoError } from "./errors.js";
export { startMicrophone, toBase64, toPcm16 } from "./audio.js";
export { RealtimeSession } from "./realtime.js";
export const DEFAULT_BASE_URL = "https://api.withkaya.com";
const env = (name) => globalThis.process?.env?.[name];
export class Mpimisso {
    baseURL;
    apiKey;
    fetcher;
    timeoutMs;
    wsFactory;
    constructor(opts = {}) {
        this.baseURL = (opts.baseURL ?? env("MPIMISSO_BASE_URL") ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
        this.apiKey = opts.apiKey ?? env("MPIMISSO_API_KEY");
        this.fetcher = opts.fetch ?? globalThis.fetch.bind(globalThis);
        this.timeoutMs = opts.timeoutMs ?? 60_000;
        this.wsFactory = opts.webSocket;
    }
    // --- HTTP ---------------------------------------------------------------------------------
    /** POST /v1/requests: any request; the API chooses the model. */
    async request(req) {
        const res = await this.post("/v1/requests", { ...req, stream: false });
        return (await res.json());
    }
    /** POST /v1/requests with "stream": the events as they arrive (today: one result, then done). */
    async *stream(req) {
        const res = await this.post("/v1/requests", { ...req, stream: true });
        if (!res.body)
            throw new MpimissoError("The answer has no body.", res.status, "network_error");
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = "";
        for (;;) {
            const { value, done } = await reader.read();
            if (value)
                buf += value;
            let cut;
            while ((cut = buf.indexOf("\n\n")) >= 0) {
                const block = buf.slice(0, cut);
                buf = buf.slice(cut + 2);
                const event = block.match(/^event: (.*)$/m)?.[1];
                const data = JSON.parse(block.match(/^data: (.*)$/m)?.[1] ?? "null");
                if (event === "result")
                    yield { type: "result", result: data };
                else if (event === "done")
                    return yield { type: "done" };
                else if (event === "error")
                    throw new MpimissoError(data.error, res.status, data.code, data);
            }
            if (done)
                return;
        }
    }
    /** Text or speech into another language. */
    async translate(p) {
        return this.request({ task: "translate", ...(await withAudio(p)) });
    }
    /** Speech to text, in the spoken language. */
    async transcribe(p) {
        return this.request({ task: "transcribe", ...(await withAudio(p)) });
    }
    /** What the API can do now, and the model that does each thing. */
    async routes() {
        const res = await this.call("/v1/routes", { method: "GET" }, false);
        return (await res.json()).routes;
    }
    /** Credits left on the account. */
    async account() {
        const res = await this.call("/v1/account", { method: "GET" });
        const b = (await res.json());
        return { creditsLeft: b.credits_left, charsPerCredit: b.chars_per_credit };
    }
    // --- realtime -----------------------------------------------------------------------------
    realtime = {
        /**
         * A token that opens one realtime session within 60 s. Make it on your server (with the API key) and give it
         * to the browser, which passes it to `connect({ ..., token })`.
         */
        createToken: async () => {
            const res = await this.call("/v1/realtime/tokens", { method: "POST" });
            return (await res.json());
        },
        /** Opens a session; resolves once the server has accepted it (`session.started`). */
        connect: async (opts) => {
            const { token: given, ...session } = opts;
            const token = given ?? (await this.realtime.createToken()).token;
            const url = this.baseURL.replace(/^http/, "ws") + "/v1/realtime";
            const factory = this.wsFactory ??
                ((u, protocols) => {
                    if (typeof WebSocket === "undefined")
                        throw new Error("No global WebSocket here: pass the webSocket option.");
                    return new WebSocket(u, protocols);
                });
            return RealtimeSession.open(factory, url, token, session);
        },
    };
    // --- plumbing -----------------------------------------------------------------------------
    post(path, body) {
        return this.call(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    }
    async call(path, init, auth = true) {
        if (auth && !this.apiKey)
            throw new Error("This call needs an API key (apiKey or MPIMISSO_API_KEY).");
        const headers = new Headers(init.headers);
        if (auth)
            headers.set("Authorization", `Bearer ${this.apiKey}`);
        let res;
        try {
            res = await this.fetcher(this.baseURL + path, { ...init, headers, signal: AbortSignal.timeout(this.timeoutMs) });
        }
        catch (e) {
            throw new MpimissoError(`Could not reach the API: ${e.message}`, 0, "network_error");
        }
        if (res.ok)
            return res;
        const body = (await res.json().catch(() => null));
        throw new MpimissoError(body?.error ?? `HTTP ${res.status}`, res.status, body?.code ?? "internal_error", body);
    }
}
/** The params as a request body: audio given as bytes or a Blob becomes base64. */
async function withAudio(p) {
    if (!("audio" in p) || typeof p.audio === "string")
        return p;
    const audioType = p.audioType ?? (typeof Blob !== "undefined" && p.audio instanceof Blob ? p.audio.type || undefined : undefined);
    return { ...p, audio: await toBase64(p.audio), ...(audioType ? { audioType } : {}) };
}
