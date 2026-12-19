/** An error answered by the API (HTTP status, or the "error" event of a realtime session), or a network failure. */
export class MpimissoError extends Error {
    /** HTTP status; 0 for a network failure or a realtime error. */
    status;
    code;
    /** The whole error body (e.g. retry_after, credits_left). */
    body;
    /** The utterance or text a realtime error belongs to. */
    segmentId;
    constructor(message, status, code, body = null, segmentId) {
        super(message);
        this.name = "MpimissoError";
        this.status = status;
        this.code = code;
        this.body = body;
        this.segmentId = segmentId;
    }
    /** Seconds to wait before trying again (rate limits). */
    get retryAfter() {
        const r = this.body?.retry_after;
        return typeof r === "number" ? r : undefined;
    }
}
