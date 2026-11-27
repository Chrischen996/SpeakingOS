import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { GeminiClient } from '../gemini.js';
import { BUILTIN_PROVIDERS } from '../registry.js';

type FetchMock = Mock<(url: string, init?: RequestInit) => Promise<unknown>>;

const gemini = BUILTIN_PROVIDERS.find((provider) => provider.name === 'gemini')!;

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) } as unknown as Response;
}

function fetchMockOf(responses: Array<() => unknown | Promise<unknown>>): FetchMock {
  let index = 0;
  return vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(async () => {
    const next = index < responses.length ? index++ : responses.length - 1;
    return responses[next]();
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.LLM_API_KEY;
  delete process.env.GEMINI_API_KEY;
});

describe('GeminiClient', () => {
  it('calls generateContent with the normalized URL and reports usage', async () => {
    process.env.GEMINI_API_KEY = 'g-key';
    const fetchMock = fetchMockOf([() =>
      jsonResponse({
        candidates: [{ content: { parts: [{ text: 'greetings' }] } }],
        usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 4, totalTokenCount: 6 },
      }),
    ]);
    vi.stubGlobal('fetch', fetchMock);

    const client = new GeminiClient(gemini);
    const result = await client.chat([{ role: 'user', content: 'hi' }]);

    expect(result.text).toBe('greetings');
    expect(result.usage).toEqual({ promptTokens: 2, completionTokens: 4, totalTokens: 6 });
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    );
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>)['x-goog-api-key']).toBe('g-key');
  });

  it('tolerates a trailing /v1beta in the configured baseUrl', async () => {
    process.env.GEMINI_API_KEY = 'g-key';
    const fetchMock = fetchMockOf([() => jsonResponse({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] })]);
    vi.stubGlobal('fetch', fetchMock);

    const client = new GeminiClient({ ...gemini, baseUrl: 'https://generativelanguage.googleapis.com/v1beta' });
    await client.chat([{ role: 'user', content: 'hi' }]);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    );
  });

  it('strips the models/ prefix when listing the catalog', async () => {
    process.env.GEMINI_API_KEY = 'g-key';
    const fetchMock = fetchMockOf([() =>
      jsonResponse({
        models: [
          { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
          { name: 'models/gemini-2.0-pro' },
        ],
      }),
    ]);
    vi.stubGlobal('fetch', fetchMock);

    const client = new GeminiClient(gemini);
    expect(await client.listModels()).toEqual([
      { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
      { id: 'gemini-2.0-pro' },
    ]);
  });
});
