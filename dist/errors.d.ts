import type { ApiErrorBody, ErrorCode } from "./protocol.js";
/** An error answered by the API (HTTP status, or the "error" event of a realtime session), or a network failure. */
export declare class MpimissoError extends Error {
    /** HTTP status; 0 for a network failure or a realtime error. */
    readonly status: number;
    readonly code: ErrorCode | "network_error";
    /** The whole error body (e.g. retry_after, credits_left). */
    readonly body: ApiErrorBody | null;
    /** The utterance or text a realtime error belongs to. */
    readonly segmentId?: number;
    constructor(message: string, status: number, code: ErrorCode | "network_error", body?: ApiErrorBody | null, segmentId?: number);
    /** Seconds to wait before trying again (rate limits). */
    get retryAfter(): number | undefined;
}
