/**
 * Local Whisper server on loopback — "voice that stays on your machine"
 * (open-skydive's `LocalWhisper` + `loopback_url` + `probe_local`,
 * audio/stt.py, MIT). Audio never leaves the machine:
 *
 *   - the base URL must be a literal IP loopback (127.0.0.0/8 or ::1).
 *     A hostname such as "localhost" is refused: it could be pointed
 *     elsewhere in /etc/hosts, and anything else would send the audio
 *     off the machine;
 *   - no credentials in the URL, no API key sent;
 *   - redirects are refused, never followed to wherever they point.
 *
 * The server speaks the OpenAI-compatible wire protocol (whisper.cpp's
 * server, faster-whisper-server, …), so this is the compatible adapter
 * with a locked-down base URL. SpeakingOS forwards the stored recording
 * blob as-is; servers that need WAV want a recording made as WAV (or
 * point this at a server with ffmpeg-based decoding, e.g.
 * faster-whisper-server).
 */
import { isIP } from 'node:net';
import { speechFetch, stripSlash } from './http.js';
import {
  OpenAiCompatibleTranscription,
  type OpenAiCompatibleOptions,
} from './openai-compatible.js';
import type { AudioDownloader } from './types.js';

export const LOCAL_WHISPER_VENDOR = 'whisper-local';
/** Dialect name whisper.cpp ignores; faster-whisper servers want a real model id. */
export const LOCAL_WHISPER_DEFAULT_MODEL = 'whisper-1';

export class LocalSpeechUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalSpeechUrlError';
  }
}

function isLoopbackHost(host: string): boolean {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (isIP(bare) === 0) return false; // literal IPs only — no hostnames, not even "localhost"
  if (bare === '::1') return true;
  // 127.0.0.0/8. Node's URL normalizes exotic IPv4 spellings (2130706433,
  // 0x7f000001, 0177.0.0.1) to dotted quad, and isIP() rejects the rest.
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare);
}

/**
 * The base URL if it points at this machine's loopback interface, else
 * throw. Returns the URL with any trailing slash removed.
 */
export function loopbackUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new LocalSpeechUrlError(`bad local speech-to-text URL ${JSON.stringify(url)}`);
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    throw new LocalSpeechUrlError(
      `local speech-to-text URL must be http://127.0.0.1:PORT/v1, got ${JSON.stringify(url)}`,
    );
  }
  if (!isLoopbackHost(parsed.hostname)) {
    throw new LocalSpeechUrlError(
      `local speech-to-text must listen on 127.0.0.1 (this machine only), got host ${JSON.stringify(parsed.hostname)}`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new LocalSpeechUrlError(
      'local speech-to-text URL must not carry a user name or password',
    );
  }
  return stripSlash(url);
}

export interface LocalWhisperOptions {
  model?: string;
  baseUrl: string;
  language?: string;
  downloadAudio?: AudioDownloader;
}

export class LocalWhisperTranscription extends OpenAiCompatibleTranscription {
  constructor(options: LocalWhisperOptions) {
    const compat: OpenAiCompatibleOptions = {
      vendor: LOCAL_WHISPER_VENDOR,
      model: options.model || LOCAL_WHISPER_DEFAULT_MODEL,
      baseUrl: loopbackUrl(options.baseUrl),
      apiKey: null,
      language: options.language,
      downloadAudio: options.downloadAudio,
      refuseRedirects: true,
    };
    super(compat);
  }

  /** The validated loopback base URL (for probing/reporting). */
  get localBaseUrl(): string {
    return this.baseUrl;
  }
}

/**
 * Does a local Whisper server answer? Plain words, never throws, sends no
 * audio: a tiny GET (the model list when the server has one, else its front
 * page), under the same loopback / no-redirect rules as transcription.
 */
export async function probeLocalWhisper(baseUrl: string, timeoutMs = 1500): Promise<string> {
  let base: string;
  try {
    base = loopbackUrl(baseUrl);
  } catch (error) {
    return `REFUSED: ${error instanceof Error ? error.message : String(error)}`;
  }
  const origin = new URL(base).origin;
  const get = async (url: string): Promise<Response | null> => {
    try {
      // speechFetch enforces SPEECH_TIMEOUT_MS (default 120 s); a probe
      // wants a quick answer, so race it against the probe timeout instead.
      return await Promise.race([
        speechFetch(url, { redirect: 'manual' }, 'whisper-local/probe'),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
      ]);
    } catch {
      return null;
    }
  };
  for (const url of [`${base}/models`, `${origin}/`]) {
    const response = await get(url);
    if (response === null) return `not running (${base}): no server answered`;
    if (response.status >= 300 && response.status < 400)
      return `REFUSED: ${url} redirects elsewhere`;
    if (response.status < 400) return `answers at ${base}`;
  }
  return `answers at ${base} (transcription not checked)`;
}
