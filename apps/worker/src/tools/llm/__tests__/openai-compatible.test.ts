import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { llmFetch, llmTimeoutMs, OpenAiChatClient, OpenAiResponsesClient, parseJsonReply } from '../openai-compatible.js';
import { BUILTIN_PROVIDERS } from '../registry.js';

type FetchMock = Mock<(url: string, init?: RequestInit) => Promise<unknown>>;

const deepseek = BUILTIN_PROVIDERS.find((provider) => provider.name === 'deepseek')!;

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
  delete process.env.DEEPSEEK_API_KEY;
  delete process.env.LLM_TIMEOUT_MS;
});

describe('OpenAiChatClient', () => {
  it('sends the vendor key as Bearer and normalizes text + usage', async () => {
    process.env.DEEPSEEK_API_KEY = 'sk-test';
    const fetchMock = fetchMockOf([() =>
      jsonResponse({
        choices: [{ message: { content: 'hello' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    ]);
    vi.stubGlobal('fetch', fetchMock);

    const client = new OpenAiChatClient(deepseek);
    const result = await client.chat([{ role: 'user', content: 'hi' }]);

    expect(result.text).toBe('hello');
    expect(result.usage).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });
    expect(client.lastUsage?.totalTokens).toBe(15);
    const init = fetchMock.mock.calls[0][1];
    expect(init?.headers as Record<string, string>).toMatchObject({ Authorization: 'Bearer sk-test' });
    expect(JSON.parse(init?.body as string)).toMatchObject({ model: 'deepseek-chat' });
  });

  it('prefers LLM_API_KEY over the vendor key', async () => {
    process.env.LLM_API_KEY = 'global-key';
    const fetchMock = fetchMockOf([() => jsonResponse({ choices: [{ message: { content: 'ok' } }] })]);
    vi.stubGlobal('fetch', fetchMock);

    const client = new OpenAiChatClient(deepseek);
    await client.chat([{ role: 'user', content: 'hi' }]);
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe('Bearer global-key');
  });

  it('throws a clear error on HTTP failure with the upstream detail', async () => {
    process.env.DEEPSEEK_API_KEY = 'sk-bad';
    const fetchMock = fetchMockOf([() => jsonResponse({ error: 'quota exhausted' }, 401)]);
    vi.stubGlobal('fetch', fetchMock);

    const client = new OpenAiChatClient(deepseek);
    await expect(client.chat([{ role: 'user', content: 'hi' }])).rejects.toThrow(/HTTP 401.*quota exhausted/s);
  });

  it('falls back to json_object when strict json_schema is rejected upstream', async () => {
    process.env.DEEPSEEK_API_KEY = 'sk-test';
    const fetchMock = fetchMockOf([
      () => jsonResponse({ error: 'json_schema is not supported' }, 400),
      () => jsonResponse({ choices: [{ message: { content: ' {"a":1} ' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
    ]);
    vi.stubGlobal('fetch', fetchMock);

    const client = new OpenAiChatClient(deepseek);
    const result = await client.chatJson<{ a: number }>([{ role: 'user', content: 'give me json' }], { type: 'object', required: ['a'], properties: { a: { type: 'number' } } });

    expect(result).toEqual({ a: 1 });
    const bodies = fetchMock.mock.calls.map((call) => JSON.parse((call[1]?.body as string)));
    expect(bodies[0].response_format).toEqual({ type: 'json_schema', json_schema: expect.objectContaining({ strict: true }) });
    expect(bodies[1].response_format).toEqual({ type: 'json_object' });
  });

  it('tolerates prose around the JSON object', () => {
    expect(parseJsonReply<{ a: number }>('sure! {"a":2} hope that helps')).toEqual({ a: 2 });
  });
});

describe('OpenAiResponsesClient', () => {
  it('maps responses-API output and usage to the normalized shape', async () => {
    process.env.DEEPSEEK_API_KEY = 'sk-test';
    const fetchMock = fetchMockOf([() =>
      jsonResponse({
        output: [{ content: [{ type: 'output_text', text: 'hi there' }] }],
        usage: { input_tokens: 4, output_tokens: 2 },
      }),
    ]);
    vi.stubGlobal('fetch', fetchMock);

    const client = new OpenAiResponsesClient(deepseek);
    const result = await client.chat([
      { role: 'system', content: 'be terse' },
      { role: 'user', content: 'hello' },
    ]);

    expect(result.text).toBe('hi there');
    expect(result.usage).toEqual({ promptTokens: 4, completionTokens: 2, totalTokens: undefined });
    const body = JSON.parse((fetchMock.mock.calls[0][1]?.body as string));
    expect(body.instructions).toBe('be terse');
    expect(fetchMock.mock.calls[0][0]).toContain('/responses');
  });
});

describe('llmFetch / timeout', () => {
  it('reports the configured timeout value', () => {
    process.env.LLM_TIMEOUT_MS = '5000';
    expect(llmTimeoutMs()).toBe(5000);
    delete process.env.LLM_TIMEOUT_MS;
    process.env.LLM_TIMEOUT_MS = 'not-a-number';
    expect(llmTimeoutMs()).toBe(120_000);
  });

  it('wraps a signal abort into a readable timeout error', async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(async (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('The operation was aborted');
          error.name = 'AbortError';
          reject(error);
        });
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    process.env.LLM_TIMEOUT_MS = '50';
    await expect(llmFetch('https://example.invalid/chat/completions', { method: 'POST' }, 'test-label')).rejects.toThrow(
      /LLM request timed out after 50 ms \(test-label\)/,
    );
  });

  it('passes non-abort errors through unchanged', async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>(async () => Promise.reject(new Error('ECONNREFUSED')));
    vi.stubGlobal('fetch', fetchMock);
    await expect(llmFetch('https://example.invalid/x')).rejects.toThrow('ECONNREFUSED');
  });
});
