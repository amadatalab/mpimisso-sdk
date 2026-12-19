/**
 * The SDK's HTTP client against a small stand-in of the API (POST /v1/requests, /v1/account), and the audio
 * helper. The realtime protocol is tested against the API itself, where the API is developed.
 */

import { afterAll, beforeAll, expect, test } from "bun:test";
import { Mpimisso, MpimissoError, toPcm16, type Result } from "../src/index";

let server: ReturnType<typeof Bun.serve>;
let base = "";
const seenBodies: unknown[] = [];

function result(over: Partial<Result>): Result {
  return { id: "r1", task: "translate", sourceLang: "pt", targetLang: "xch", model: "m", text: "", confidence: 0.9, usage: { chars: 3, credits: 0.03 }, creditsLeft: 9.97, ...over };
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (req.headers.get("Authorization") !== "Bearer xch_test") return Response.json({ error: "bad key", code: "invalid_api_key" }, { status: 401 });
      if (url.pathname === "/v1/account") return Response.json({ credits_left: 12.5, chars_per_credit: 100 });
      if (url.pathname === "/v1/requests") {
        const body = (await req.json()) as { stream: boolean; textContent?: string; sourceLang?: string };
        seenBodies.push(body);
        if (!body.sourceLang) return Response.json({ error: "Give the sourceLang", code: "source_lang_required" }, { status: 400 });
        const r = result({ text: `<${body.textContent ?? "audio"}>` });
        if (!body.stream) return Response.json(r);
        return new Response(`event: result\ndata: ${JSON.stringify(r)}\n\nevent: done\ndata: {}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }
      return Response.json({ error: "not found", code: "not_found" }, { status: 404 });
    },
  });
  base = `http://localhost:${server.port}`;
});

afterAll(() => server.stop(true));

const client = () => new Mpimisso({ apiKey: "xch_test", baseURL: base });

test("translate text: the body names the task and languages, never a model", async () => {
  const r = await client().translate({ sourceLang: "pt", targetLang: "xch", textContent: "Olá" });
  expect(r.text).toBe("<Olá>");
  expect(seenBodies.at(-1)).toEqual({ task: "translate", sourceLang: "pt", targetLang: "xch", textContent: "Olá", stream: false });
});

test("audio as bytes or a Blob is sent as base64 with its type", async () => {
  await client().transcribe({ sourceLang: "xch", audio: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" }) });
  expect(seenBodies.at(-1)).toMatchObject({ task: "transcribe", audio: "AQID", audioType: "audio/webm" });
});

test("stream yields the result, then done", async () => {
  const events = [];
  for await (const ev of client().stream({ task: "translate", sourceLang: "pt", textContent: "a" })) events.push(ev);
  expect(events.map(e => e.type)).toEqual(["result", "done"]);
});

test("errors carry the status and code", async () => {
  const e = await client().request({ task: "translate", textContent: "x" }).catch(e => e);
  expect(e).toBeInstanceOf(MpimissoError);
  expect([e.status, e.code]).toEqual([400, "source_lang_required"]);
  const bad = await new Mpimisso({ apiKey: "xch_nope", baseURL: base }).account().catch(e => e);
  expect(bad.code).toBe("invalid_api_key");
  expect(await client().account()).toEqual({ creditsLeft: 12.5, charsPerCredit: 100 });
});

test("toPcm16 takes a microphone's 48 kHz floats to 16 kHz 16-bit", () => {
  const pcm = toPcm16(Float32Array.from({ length: 4800 }, () => 0.5), 48000);
  expect(pcm.length).toBe(1600);
  expect(pcm[0]).toBe(Math.round(0.5 * 0x7fff));
});
