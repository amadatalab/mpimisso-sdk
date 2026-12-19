/**
 * The wire protocol of the Mpimisso API: the unified request, its result, and the realtime (WebSocket) events.
 *
 * One source of truth for the SDK (this package) and the API's router (built on these same types), so the two
 * cannot drift. The client never names a model: the router serves every request with the latest live model for
 * its task, input and output modalities, languages and delivery.
 *
 * Transports:
 *   POST /v1/requests            a UnifiedRequest, answered with a Result (JSON) or, with "stream": true, with
 *                                server-sent events ("result", then "done")
 *   GET  /v1/realtime            WebSocket: a session that takes audio as it is spoken (or text) and sends
 *                                results as they are ready; see ClientEvent and ServerEvent
 *   POST /v1/realtime/tokens     a short-lived token for opening a realtime session from a browser
 *   GET  /v1/routes              what the API can do now (task, modalities, languages, delivery)
 */
// ------------------------------------------------------------------------------------------------
// Realtime (WebSocket /v1/realtime)
// ------------------------------------------------------------------------------------------------
/** The subprotocol of the realtime API; a token is sent as a second one: `mpimisso.token.<token>`. */
export const REALTIME_PROTOCOL = "mpimisso.v1";
export const TOKEN_PROTOCOL_PREFIX = "mpimisso.token.";
/** Audio of a realtime session, sent as binary WebSocket messages: 16-bit little-endian PCM, mono, 16 kHz. */
export const REALTIME_AUDIO = { encoding: "pcm_s16le", sampleRate: 16000, channels: 1 };
/** Close codes of a realtime session (besides 1000, normal end). */
export const CLOSE = {
    badRequest: 4400,
    insufficientCredits: 4402,
    timeout: 4408,
    internal: 4500,
};
export const MAX_TEXT_CHARS = 500;
/** The longest utterance the speech models take; longer speech is cut there. */
export const MAX_AUDIO_SECONDS = 30;
