/**
 * Shared HTTP helpers for speech adapters: one fetch with a hard timeout
 * (a hung endpoint must never wedge a BullMQ job — same rule as the LLM
 * layer's `llmFetch`), and vendor error bodies reduced to a short,
 * credential-scrubbed message (open-skydive's `_safe_error_text` idea,
 * MIT): surface the status and the provider's error message, never echo
 * whole payloads — or anything key-shaped — into logs/session errors.
 */

const DEFAULT_SPEECH_TIMEOUT_MS = 120_000;

/** Per-request speech timeout in ms (override: SPEECH_TIMEOUT_MS). */
export function speechTimeoutMs(): number {
  const raw = process.env.SPEECH_TIMEOUT_MS;
  const value = raw ? Number(raw) : DEFAULT_SPEECH_TIMEOUT_MS;
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_SPEECH_TIMEOUT_MS;
}

export function stripSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** fetch with a hard timeout; timeouts become a readable error, not a hang. */
export async function speechFetch(
  input: string,
  init: RequestInit = {},
  label = 'speech',
): Promise<Response> {
  const timeoutMs = speechTimeoutMs();
  try {
    return await fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new Error(
        `Speech-to-text request timed out after ${timeoutMs} ms (${label}); set SPEECH_TIMEOUT_MS to adjust`,
      );
    }
    throw error;
  }
}

function scrub(text: string): string {
  return text
    .replace(/Bearer\s+\S+/gi, 'Bearer •')
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-•')
    .replace(/(api[_-]?key["'=:\s]+)[A-Za-z0-9_-]{8,}/gi, '$1•');
}

/** Short, credential-scrubbed explanation of a vendor error body. */
export function safeErrorText(body: string, limit = 200): string {
  let text = body;
  try {
    const data = JSON.parse(body) as unknown;
    let err: unknown = data;
    if (data !== null && typeof data === 'object' && 'error' in data) {
      err = (data as { error: unknown }).error;
      if (
        Array.isArray(err) &&
        err.length > 0 &&
        err[0] !== null &&
        typeof err[0] === 'object' &&
        'error' in err[0]
      ) {
        err = (err[0] as { error: unknown }).error;
      }
    }
    if (err !== null && typeof err === 'object') {
      const record = err as Record<string, unknown>;
      text = String(record.message ?? record.type ?? record.status ?? err);
      const code = record.code;
      if (typeof code === 'string' && code !== '' && !text.includes(code))
        text = `${code}: ${text}`;
    } else {
      text = String(err);
    }
  } catch {
    // Not JSON: fall through with the raw body.
  }
  // Scrub before cutting, so a key is never left half-visible at the limit.
  return scrub(text).slice(0, limit);
}

/** "STT HTTP 401: Incorrect API key provided…" — status + safe message only. */
export function httpError(status: number, body: string): Error {
  return new Error(`STT HTTP ${status}: ${safeErrorText(body)}`);
}

const EXTENSIONS: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/ogg': 'ogg',
  'audio/mp4': 'mp4',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
};

/** Upload filename for a recording blob: keep the container the service expects. */
export function audioFilename(mimeType: string): string {
  const base = (mimeType.split(';')[0] ?? '').trim().toLowerCase();
  return `answer.${EXTENSIONS[base] ?? 'audio'}`;
}
