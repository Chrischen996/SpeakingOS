import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeepSeekTranscription, DEEPSEEK_ASR_MAX_SECONDS } from '../deepseek.js';
import { GeminiTranscription } from '../gemini.js';
import { OpenAiCompatibleTranscription } from '../openai-compatible.js';
import { AudioTooLongError, MissingSpeechKeyError, NoSpeechError } from '../types.js';
import { LocalSpeechUrlError, LocalWhisperTranscription, loopbackUrl } from '../whisper-local.js';

const download = async () => Buffer.from('audio-bytes');
let fetchMock: ReturnType<typeof vi.fn>;

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

function lastCall(): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [
    string,
    RequestInit,
  ];
  return { url, init };
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OpenAiCompatibleTranscription', () => {
  const make = (
    overrides: Partial<ConstructorParameters<typeof OpenAiCompatibleTranscription>[0]> = {},
  ) =>
    new OpenAiCompatibleTranscription({
      vendor: 'openai',
      model: 'gpt-4o-transcribe',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      keyEnv: 'OPENAI_API_KEY',
      language: 'en',
      downloadAudio: download,
      ...overrides,
    });

  it('posts model/language/file to /audio/transcriptions and cleans the reply', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ text: '  Hello [BLANK_AUDIO] world  ' }));
    const result = await make().transcribe({ storageKey: 'k', mimeType: 'audio/webm' });
    expect(result).toMatchObject({ text: 'Hello world', provider: 'openai' });
    expect(typeof result.latencyMs).toBe('number');

    const { url, init } = lastCall();
    expect(url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    const form = init.body as FormData;
    expect(form.get('model')).toBe('gpt-4o-transcribe');
    expect(form.get('response_format')).toBe('json');
    expect(form.get('language')).toBe('en');
    expect((form.get('file') as File).name).toBe('answer.webm');
  });

  it('omits the language field for auto-detect', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ text: 'hola' }));
    await make().transcribe({ storageKey: 'k', mimeType: 'audio/webm', language: 'auto' });
    expect((lastCall().init.body as FormData).get('language')).toBeNull();
  });

  it('refuses before downloading anything when the key is missing', async () => {
    const downloadSpy = vi.fn(download);
    const tool = make({ apiKey: null, downloadAudio: downloadSpy });
    await expect(
      tool.transcribe({ storageKey: 'k', mimeType: 'audio/webm' }),
    ).rejects.toBeInstanceOf(MissingSpeechKeyError);
    expect(downloadSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces HTTP errors scrubbed of anything key-shaped', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          error: {
            message: 'Incorrect API key provided: sk-secretkey123456',
            code: 'invalid_api_key',
          },
        },
        401,
      ),
    );
    const error = await make()
      .transcribe({ storageKey: 'k', mimeType: 'audio/webm' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain('STT HTTP 401');
    expect(message).toContain('invalid_api_key');
    expect(message).not.toContain('sk-secretkey123456');
  });

  it('turns a noise-only transcript into NoSpeechError, not an empty answer', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ text: '[BLANK_AUDIO]' }));
    await expect(
      make().transcribe({ storageKey: 'k', mimeType: 'audio/webm' }),
    ).rejects.toBeInstanceOf(NoSpeechError);
  });
});

describe('GeminiTranscription', () => {
  const make = () =>
    new GeminiTranscription({
      model: 'gemini-2.5-flash',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'gemini-key',
      keyEnv: 'GEMINI_API_KEY',
      language: 'en',
      downloadAudio: download,
    });

  it('sends the recording inline base64 with the language named in the prompt', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ candidates: [{ content: { parts: [{ text: 'spoken words' }] } }] }),
    );
    const result = await make().transcribe({ storageKey: 'k', mimeType: 'audio/webm' });
    expect(result.text).toBe('spoken words');

    const { url, init } = lastCall();
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    );
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('gemini-key');
    const payload = JSON.parse(String(init.body)) as {
      contents: Array<{
        parts: Array<Record<string, { mime_type?: string; data?: string } & { text?: string }>>;
      }>;
      generationConfig: { maxOutputTokens: number };
    };
    const parts = payload.contents[0]!.parts;
    expect(parts[0]!.inline_data.mime_type).toBe('audio/webm');
    expect(Buffer.from(parts[0]!.inline_data.data!, 'base64').toString()).toBe('audio-bytes');
    expect(parts[1]!.text).toContain('English');
    // IELTS answers are not one-line commands: the cap must fit ~90 s of speech.
    expect(payload.generationConfig.maxOutputTokens).toBe(4096);
  });

  it('drops thought parts from the reply', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        candidates: [
          {
            content: { parts: [{ text: 'thinking…', thought: true }, { text: 'a quiet answer' }] },
          },
        ],
      }),
    );
    const result = await new GeminiTranscription({
      model: 'models/gemini-2.5-flash',
      baseUrl: 'https://x.local/v1beta',
      apiKey: 'k',
      downloadAudio: download,
    }).transcribe({ storageKey: 'k', mimeType: 'audio/wav' });
    expect(result.text).toBe('a quiet answer');
    expect(lastCall().url).toContain('/models/gemini-2.5-flash:generateContent');
  });

  it('refuses without a key', async () => {
    const tool = new GeminiTranscription({
      model: 'gemini-2.5-flash',
      baseUrl: 'https://x.local',
      apiKey: null,
      downloadAudio: download,
    });
    await expect(
      tool.transcribe({ storageKey: 'k', mimeType: 'audio/wav' }),
    ).rejects.toBeInstanceOf(MissingSpeechKeyError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('DeepSeekTranscription', () => {
  const make = (downloadAudio = download) =>
    new DeepSeekTranscription({
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'ds-key',
      keyEnv: 'DEEPSEEK_API_KEY',
      downloadAudio,
    });

  it('refuses over-long audio before downloading or sending anything', async () => {
    const downloadSpy = vi.fn(download);
    const tool = make(downloadSpy);
    await expect(
      tool.transcribe({
        storageKey: 'k',
        mimeType: 'audio/webm',
        durationMs: (DEEPSEEK_ASR_MAX_SECONDS + 1) * 1000,
      }),
    ).rejects.toBeInstanceOf(AudioTooLongError);
    expect(downloadSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts the file to /v1/tools/asr with no model field', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ text: '你好世界' }));
    const result = await make().transcribe({
      storageKey: 'k',
      mimeType: 'audio/webm',
      durationMs: 30_000,
    });
    expect(result).toMatchObject({ text: '你好世界', provider: 'deepseek' });
    const { url, init } = lastCall();
    expect(url).toBe('https://api.deepseek.com/v1/tools/asr');
    expect((init.body as FormData).get('model')).toBeNull();
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer ds-key');
  });
});

describe('loopbackUrl (whisper-local guard)', () => {
  it('accepts literal loopback IPs only', () => {
    expect(loopbackUrl('http://127.0.0.1:8080/v1')).toBe('http://127.0.0.1:8080/v1');
    expect(loopbackUrl('http://127.0.0.1:8080/v1/')).toBe('http://127.0.0.1:8080/v1');
    expect(loopbackUrl('http://[::1]:8080/v1')).toBe('http://[::1]:8080/v1');
    expect(loopbackUrl('http://127.5.0.1:9000/v1')).toBe('http://127.5.0.1:9000/v1');
  });

  it('refuses hostnames (even localhost), LAN addresses, credentials and junk', () => {
    for (const url of [
      'http://localhost:8080/v1',
      'https://example.com/v1',
      'http://192.168.1.10:8080/v1',
      'http://user:pass@127.0.0.1:8080/v1',
      'ftp://127.0.0.1/v1',
      'not a url',
    ]) {
      expect(() => loopbackUrl(url), url).toThrow(LocalSpeechUrlError);
    }
  });
});

describe('LocalWhisperTranscription', () => {
  it('sends no key, refuses redirects, and validates at construction', async () => {
    const tool = new LocalWhisperTranscription({
      baseUrl: 'http://127.0.0.1:8178/v1',
      model: '',
      downloadAudio: download,
    });
    expect(tool.provider).toBe('whisper-local');
    expect(tool.model).toBe('whisper-1');

    fetchMock.mockResolvedValue(jsonResponse({ text: 'local words' }));
    const result = await tool.transcribe({ storageKey: 'k', mimeType: 'audio/webm' });
    expect(result.text).toBe('local words');
    const { url, init } = lastCall();
    expect(url).toBe('http://127.0.0.1:8178/v1/audio/transcriptions');
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(init.redirect).toBe('manual');

    fetchMock.mockResolvedValue(jsonResponse({}, 302));
    await expect(tool.transcribe({ storageKey: 'k', mimeType: 'audio/webm' })).rejects.toThrow(
      /redirect/,
    );

    expect(() => new LocalWhisperTranscription({ baseUrl: 'http://localhost:8178/v1' })).toThrow(
      LocalSpeechUrlError,
    );
  });
});
