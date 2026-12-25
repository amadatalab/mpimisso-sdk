# Mpimisso SDK (TypeScript)

Translation and transcription for Changana (`xch`), Portuguese (`pt`) and English (`en`), over HTTP and
realtime WebSocket sessions. Works in browsers, Node 22+, Bun, Deno and Cloudflare Workers.

You never choose a model. You say what you want (the task, the languages, text or speech, and whether you need
results while the speech is still arriving) and the API serves it with its latest model. Each result tells you
which model served it (`result.model`), for your records.

Documentation: https://withkaya.com/docs

## Install

From GitHub (the built `dist/` is in the repository, so no build step runs on install):

```bash
npm install github:amadatalab/mpimisso-sdk#v0.2.0
# bun add github:amadatalab/mpimisso-sdk#v0.2.0
# pnpm add github:amadatalab/mpimisso-sdk#v0.2.0
```

## Setup

```ts
import { Mpimisso } from "@amadatalab/mpimisso-sdk";

const client = new Mpimisso({
  apiKey: process.env.MPIMISSO_API_KEY, // xch_..., from https://api.withkaya.com/plataforma
  // baseURL: "https://api.withkaya.com" (the default; or set MPIMISSO_BASE_URL)
});
```

Keep the API key on your server. In a browser, use realtime tokens (see below).

## Text

```ts
const r = await client.translate({ sourceLang: "pt", targetLang: "xch", textContent: "Bom dia, como estás?" });
console.log(r.text);        // the translation
console.log(r.usage);       // { chars, credits }
console.log(r.creditsLeft);
```

Without `targetLang`, Changana goes to Portuguese and Portuguese to Changana. English input needs a `targetLang`.

## Speech

Audio can be a `Blob`/`File`, bytes (`Uint8Array`, `ArrayBuffer`) or base64. Send 0.5 to 30 seconds in any common
format (wav, mp3, ogg, webm, m4a). Transcription hears Changana and Portuguese; translation hears Changana,
Portuguese and English, into any of the three.

```ts
const t = await client.transcribe({ sourceLang: "xch", audio: file });               // text in the spoken language
const s = await client.translate({ sourceLang: "xch", targetLang: "pt", audio: file }); // s.transcription, s.text
```

## Any request

`translate` and `transcribe` are shortcuts for `request`, which takes the whole request:

```ts
await client.request({
  task: "translate",
  sourceLang: "pt",
  targetLang: "en",
  inputModalities: ["text"],   // optional: worked out from the content
  outputModalities: ["text"],  // optional: speech output is not available yet
  textContent: "Olá",
});

for await (const ev of client.stream({ task: "translate", sourceLang: "pt", textContent: "Olá" })) {
  if (ev.type === "result") console.log(ev.result.text);
}

console.log(await client.routes()); // what the API can do now, and with which model
```

## Realtime

A realtime session takes speech as it is spoken and sends a result for each utterance (the server finds the
pauses). It transcribes or translates while the person speaks:

- `task: "transcribe"`: `transcript.partial` events carry the text heard so far, then the utterance's `result` has
  its final text, punctuated and with numbers in digits.
- `task: "translate"`: `translation.partial` events carry the words already fixed (`committed`, which never
  changes) and the rest (`tentative`), then the utterance's `result` has the translation and its `transcription`.

Audio is 16 kHz mono 16-bit PCM: `startMicrophone` records it in a browser, and `toPcm16` converts other float audio.

```ts
// on your server: a token that opens one session within 60 seconds
const { token } = await client.realtime.createToken();

// in the browser (no API key there)
import { Mpimisso, startMicrophone } from "@amadatalab/mpimisso-sdk";

const browserClient = new Mpimisso();
const session = await browserClient.realtime.connect({ task: "translate", sourceLang: "xch", token });
session.on("speech.started", () => showListening());
session.on("translation.partial", p => showDraft(p.segmentId, p.committed, p.tentative)); // while speaking
session.on("result", r => show(r.transcription, r.text));
session.on("error", e => console.warn(e.code, e.error));

const mic = await startMicrophone(pcm => session.sendAudio(pcm));
// ... when the user stops:
await mic.stop();
const { usage } = await session.end(); // waits for the last results
```

Live transcription (captions) is the same session with `task: "transcribe"`:

```ts
const captions = await browserClient.realtime.connect({ task: "transcribe", sourceLang: "pt", token });
captions.on("transcript.partial", p => showDraft(p.segmentId, p.text)); // changes as more is heard
captions.on("result", r => showFinal(r.segmentId, r.text));             // punctuated, replaces the draft
```

On a server you can leave out `token`: `connect` gets one with your API key. Other options:

- `turnDetection: null`: you end each utterance yourself with `session.commit()`.
- `turnDetection: { type: "silence", silenceMs: 1000 }`: wait longer before ending an utterance (default 700 ms).
- `inputModalities: ["text"]`: a session of texts, each sent with `session.sendText(text)`.
- `for await (const ev of session)`: read every event in order, instead of using `on`.

Events: `session.started`, `speech.started`, `speech.stopped`, `transcript.partial` (a transcription so far),
`translation.partial` (a translation so far: `text`, `committed`, `tentative`, and the `transcription` heard so far),
`result`, `error`, `session.ended`. `session.started` says whether the session sends partials. Each utterance costs
the same as an HTTP request.

## LiveKit

`MpimissoSTT` is the speech-to-text of a [LiveKit agent](https://docs.livekit.io/agents/) (Node.js): Changana or
Portuguese spoken in a room becomes text while it is said. It is a separate import, and needs `@livekit/agents`
(1.12.1 or later) and `@livekit/rtc-node`; the rest of the SDK does not.

```ts
import { voice } from "@livekit/agents";
import { MpimissoSTT } from "@amadatalab/mpimisso-sdk/livekit";

const session = new voice.AgentSession({
  stt: new MpimissoSTT({ language: "xch" }), // or "pt"; the key from apiKey or MPIMISSO_API_KEY
  turnHandling: { turnDetection: "stt" },    // a turn ends at the pauses Mpimisso finds
  // llm, tts: any of LiveKit's, for a voice agent
});
session.on(voice.AgentSessionEventTypes.UserInputTranscribed, ev => console.log(ev.isFinal, ev.transcript));
```

Options: `language` (required), `silenceMs` (silence that ends an utterance, default 700), `threshold` (how loud
speech is, default 0.015), and `apiKey`, `baseURL`... as in the client, or a `client` you already have. After a quiet
period the first session can take up to a minute to start; the audio is kept meanwhile. A complete agent is in the
[documentation](https://withkaya.com/docs#livekit).

## Errors

Every failure throws (or, in a session, sends) a `MpimissoError` with `status` (HTTP; 0 in a session or on a
network error), `code` and `body`:

| code | meaning |
| --- | --- |
| `invalid_api_key` | missing or revoked key, or an expired realtime token |
| `insufficient_credits` | not enough credits (a session closes with 4402) |
| `rate_limited` | too many requests per minute (`err.retryAfter` seconds) |
| `source_lang_required`, `invalid_lang`, `invalid_target`, `target_needed` | the languages |
| `unsupported_modalities`, `lang_not_supported` | no model does this yet (e.g. English transcription) |
| `route_not_live` | the model for this is coming, not live yet |
| `text_too_long`, `audio_too_large`, `invalid_audio` | the content |
| `model_unavailable` | the model did not answer: try again |

## Price

1 credit = 100 characters: the text you send, or the transcription of the speech.

## Development

```bash
bun install
bun test
bun run check
bun run build   # dist/ (ESM + type declarations): commit it with every release, then tag (v0.1.0, ...)
```

`src/protocol.ts` is the wire protocol: the same types the API is built on.

## License

MIT (see LICENSE).
