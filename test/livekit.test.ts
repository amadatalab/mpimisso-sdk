/**
 * MpimissoSTT (the LiveKit speech-to-text) against a scripted stand-in of the realtime API: how the session's
 * events become LiveKit's, the end of the input, flushes, a muted microphone, reconnection and refusals.
 */

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { initializeLogger, stt } from "@livekit/agents";
import { AudioFrame } from "@livekit/rtc-node";
import { MpimissoSTT } from "../src/livekit";
import type { ClientEvent, ServerEvent, SessionOptions } from "../src/index";

initializeLogger({ pretty: false, level: "silent" });

const T = stt.SpeechEventType;
type Send = (ev: Partial<ServerEvent> & { type: ServerEvent["type"] }) => void;
type Socket = { send: Send; close(code: number, reason: string): void; samples: number; commits: number };
let onAudio: (s: Socket, connection: number) => void;
let onCommit: (s: Socket) => void;
let refuse: { code: string; close: number } | null;
let sessions: SessionOptions[] = [];
let sockets: Socket[] = [];
let httpBodies: { audio: string }[] = [];
let server: ReturnType<typeof Bun.serve>;

const usage = { chars: 5, audioSeconds: 1.5, credits: 0.05 };
const result = (segmentId: number, text: string) => ({ type: "result", segmentId, id: `r${segmentId}`, text, confidence: 0.9, usage }) as never;

beforeAll(() => {
  server = Bun.serve<{ s: Socket }>({
    port: 0,
    async fetch(req, srv) {
      const { pathname } = new URL(req.url);
      if (pathname === "/v1/realtime") return srv.upgrade(req, { headers: { "Sec-WebSocket-Protocol": "mpimisso.v1" }, data: { s: undefined as never } }) ? undefined : new Response("no", { status: 400 });
      if (req.headers.get("Authorization") !== "Bearer xch_test") return Response.json({ error: "bad key", code: "invalid_api_key" }, { status: 401 });
      if (pathname === "/v1/realtime/tokens") return Response.json({ token: "t", expiresAt: 0 }, { status: 201 });
      httpBodies.push((await req.json()) as { audio: string });
      return Response.json({ id: "h1", model: "m-http", text: "Auxeni", confidence: 0.8, usage });
    },
    websocket: {
      open(ws) {
        ws.data.s = { send: ev => void ws.send(JSON.stringify(ev)), close: (c, r) => ws.close(c, r), samples: 0, commits: 0 };
        sockets.push(ws.data.s);
      },
      message(ws, msg) {
        const s = ws.data.s;
        if (typeof msg !== "string") {
          s.samples += msg.byteLength / 2;
          return onAudio(s, sockets.length);
        }
        const ev = JSON.parse(msg) as ClientEvent;
        if (ev.type === "session.start") {
          sessions.push(ev.session);
          if (refuse) {
            s.send({ type: "error", error: "refused", code: refuse.code } as never);
            return s.close(refuse.close, refuse.code);
          }
          s.send({ type: "session.started", model: "mpimisso-transcribe-1" } as never);
        } else if (ev.type === "input.audio.commit") {
          s.commits++;
          onCommit(s);
        } else if (ev.type === "session.end") {
          s.send({ type: "session.ended", usage, creditsLeft: 1 });
          s.close(1000, "done");
        }
      },
    },
  });
});
afterAll(() => server.stop(true));
beforeEach(() => {
  onAudio = () => {};
  onCommit = () => {};
  refuse = null;
  sessions = [];
  sockets = [];
  httpBodies = [];
});

const make = (over = {}) => new MpimissoSTT({ language: "xch", apiKey: "xch_test", baseURL: `http://localhost:${server.port}`, ...over });
const audio = (ms: number, rate = 16000) => new AudioFrame(new Int16Array((rate * ms) / 1000).fill(1000), rate, 1, (rate * ms) / 1000);
const fast = { connOptions: { maxRetry: 2, retryIntervalMs: 10, timeoutMs: 10_000 } };
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await Bun.sleep(10);
  expect(ok()).toBe(true);
};
async function read(stream: AsyncIterable<stt.SpeechEvent>) {
  const out: stt.SpeechEvent[] = [];
  for await (const ev of stream) out.push(ev);
  return out;
}

test("partials and finals become LiveKit's events, and the session asks for realtime transcription", async () => {
  let sent = false;
  onAudio = s => {
    if (sent) return;
    sent = true;
    s.send({ type: "speech.started", segmentId: 1, audioStartMs: 100 });
    s.send({ type: "transcript.partial", segmentId: 1, text: "auxeni" });
    s.send({ type: "speech.stopped", segmentId: 1, audioEndMs: 1500 });
    s.send(result(1, "Auxeni."));
  };
  const s = make({ silenceMs: 500 });
  const stream = s.stream();
  stream.pushFrame(audio(200));
  stream.endInput();
  const events = await read(stream);
  expect(events.map(e => e.type)).toEqual([T.START_OF_SPEECH, T.INTERIM_TRANSCRIPT, T.FINAL_TRANSCRIPT, T.RECOGNITION_USAGE, T.END_OF_SPEECH]);
  const final = events[2]!.alternatives![0];
  expect(final).toMatchObject({ text: "Auxeni.", language: "xch", confidence: 0.9 });
  expect(final.endTime - final.startTime).toBeCloseTo(1.4);
  expect(sessions).toEqual([{ task: "transcribe", sourceLang: "xch", turnDetection: { type: "silence", silenceMs: 500 } }]);
  expect([s.model, s.provider]).toEqual(["mpimisso-transcribe-1", "Mpimisso"]);
});

test("speech that goes on while a final is pending is one turn: END_OF_SPEECH comes after the last final", async () => {
  let sent = false;
  onAudio = s => {
    if (sent) return;
    sent = true;
    s.send({ type: "speech.started", segmentId: 1, audioStartMs: 0 });
    s.send({ type: "speech.stopped", segmentId: 1, audioEndMs: 900 });
    s.send({ type: "speech.started", segmentId: 2, audioStartMs: 1000 });
    s.send(result(1, "um"));
    s.send({ type: "speech.stopped", segmentId: 2, audioEndMs: 1900 });
    s.send({ type: "error", segmentId: 2, error: "try again", code: "rate_limited" }); // lost, but the turn still ends
  };
  const stream = make().stream();
  stream.pushFrame(audio(100));
  stream.endInput();
  expect((await read(stream)).map(e => e.type)).toEqual([T.START_OF_SPEECH, T.FINAL_TRANSCRIPT, T.RECOGNITION_USAGE, T.END_OF_SPEECH]);
});

test("a flush sends all the audio so far, resampled to 16 kHz, then a commit", async () => {
  let atCommit = 0;
  onCommit = s => (atCommit ||= s.samples);
  const stream = make().stream();
  for (let i = 0; i < 11; i++) stream.pushFrame(audio(10, 48000)); // not a whole number of 50 ms messages
  stream.flush();
  await until(() => sockets[0]?.commits === 1);
  expect(atCommit).toBeGreaterThan(1400); // 110 ms, less what the resampler still holds
  expect(atCommit).toBeLessThanOrEqual(1760);
  stream.close();
});

test("a microphone that stops sending ends the utterance, once", async () => {
  const stream = make().stream();
  stream.pushFrame(audio(100));
  await until(() => sockets[0]?.commits === 1);
  await Bun.sleep(600);
  expect(sockets[0]!.commits).toBe(1);
  stream.close();
});

test("a dropped session is opened again, and the audio after it goes to the new one", async () => {
  onAudio = (s, n) => {
    if (n === 1) {
      s.send({ type: "speech.started", segmentId: 1, audioStartMs: 0 });
      s.close(4500, "model unavailable");
    } else if (s.samples === 1600) {
      s.send({ type: "speech.started", segmentId: 1, audioStartMs: 0 });
      s.send(result(1, "de novo"));
    }
  };
  const stream = make().stream(fast);
  const events = read(stream);
  stream.pushFrame(audio(50));
  await until(() => sockets.length === 2);
  stream.pushFrame(audio(100));
  stream.endInput();
  const got = await events;
  expect(got.map(e => e.type)).toEqual([T.START_OF_SPEECH, T.END_OF_SPEECH, T.START_OF_SPEECH, T.FINAL_TRANSCRIPT, T.RECOGNITION_USAGE, T.END_OF_SPEECH]);
  expect(sockets[1]!.samples).toBe(1600);
});

test("refusals: no credits or a bad key are final, a model that is not there is tried again", async () => {
  const failing = async (s: MpimissoSTT) => {
    const errors: { recoverable: boolean; error: Error }[] = [];
    s.on("error", e => errors.push(e));
    expect(await read(s.stream(fast))).toEqual([]);
    return errors;
  };
  refuse = { code: "insufficient_credits", close: 4402 };
  expect(await failing(make())).toMatchObject([{ recoverable: false, error: { message: "refused" } }]);
  expect(sockets.length).toBe(1);
  expect(await failing(make({ apiKey: "xch_nope" }))).toMatchObject([{ error: { statusCode: 401 } }]);
  expect(sockets.length).toBe(1);
  refuse = { code: "model_unavailable", close: 4500 };
  expect((await failing(make())).length).toBe(1);
  expect(sockets.length).toBe(1 + 3); // the first attempt and maxRetry more
});

test("closing the stream while it connects leaves nothing open", async () => {
  const s = make();
  const errors: unknown[] = [];
  s.on("error", e => errors.push(e));
  const stream = s.stream();
  await Bun.sleep(0);
  stream.close();
  expect(await read(stream)).toEqual([]);
  await Bun.sleep(100);
  expect(errors).toEqual([]);
});

test("recognize sends one recording as WAV over HTTP", async () => {
  const ev = await make().recognize([audio(500), audio(500)]);
  expect(ev).toMatchObject({ type: T.FINAL_TRANSCRIPT, requestId: "h1", alternatives: [{ text: "Auxeni", endTime: 1 }] });
  const bytes = Buffer.from(httpBodies[0]!.audio, "base64");
  expect(bytes.subarray(0, 4).toString()).toBe("RIFF");
  expect([bytes.readUInt32LE(24), bytes.readUInt32LE(40), bytes.length]).toEqual([16000, 32000, 32044]);
});

test("the language and the key are checked at once", () => {
  expect(() => make({ language: "en" })).toThrow("language");
  const key = process.env.MPIMISSO_API_KEY;
  delete process.env.MPIMISSO_API_KEY;
  expect(() => make({ apiKey: undefined })).toThrow("API key");
  if (key !== undefined) process.env.MPIMISSO_API_KEY = key;
});
