import type { ApiErrorBody, ErrorCode } from "./protocol.js";

/** An error answered by the API (HTTP status, or the "error" event of a realtime session), or a network failure. */
export class MpimissoError extends Error {
  /** HTTP status; 0 for a network failure or a realtime error. */
  readonly status: number;
  readonly code: ErrorCode | "network_error";
  /** The whole error body (e.g. retry_after, credits_left). */
  readonly body: ApiErrorBody | null;
  /** The utterance or text a realtime error belongs to. */
  readonly segmentId?: number;

  constructor(message: string, status: number, code: ErrorCode | "network_error", body: ApiErrorBody | null = null, segmentId?: number) {
    super(message);
    this.name = "MpimissoError";
    this.status = status;
    this.code = code;
    this.body = body;
    this.segmentId = segmentId;
  }

  /** Seconds to wait before trying again (rate limits). */
  get retryAfter(): number | undefined {
    const r = this.body?.retry_after;
    return typeof r === "number" ? r : undefined;
  }
}
