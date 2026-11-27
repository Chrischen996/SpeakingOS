import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { AnthropicClient } from '../anthropic.js';
import { BUILTIN_PROVIDERS } from '../registry.js';

type FetchMock = Mock<(url: string, init?: RequestInit) => Promise<unknown>>;

const anthropic = BUILTIN_PROVIDERS.find((provider) => provider.name === 'anthropic')!;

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
  delete process.env.ANTHROPIC_API_KEY;
});

describe('AnthropicClient', () => {
  it('sends x-api-key headers and normalizes content blocks + usage', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
    const fetchMock = fetchMockOf([() =>
      jsonResponse({
        content: [{ type: 'text', text: 'hello from claude' }],
        usage: { input_tokens: 3, output_tokens: 7 },
      }),
    ]);
    vi.stubGlobal('fetch', fetchMock);

    const client = new AnthropicClient(anthropic);
    const result = await client.chat([{ role: 'system', content: 's' }, { role: 'user', content: 'hi' }]);

    expect(result.text).toBe('hello from claude');
    expect(result.usage).toEqual({ promptTokens: 3, completionTokens: 7, totalTokens: 10 });
    expect(client.lastUsage?.totalTokens).toBe(10);
    const init = fetchMock.mock.calls[0][1];
    expect(init?.headers as Record<string, string>).toMatchObject({ 'x-api-key': 'sk-ant-test' });
    expect((init?.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(fetchMock.mock.calls[0][0]).toContain('/v1/messages');
  });

  it('rejects construction without a key', () => {
    expect(() => new AnthropicClient(anthropic)).toThrow(/Missing API key.*ANTHROPIC_API_KEY/);
  });

  it('lists the model catalog', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
    const fetchMock = fetchMockOf([() => jsonResponse({ data: [{ id: 'claude-sonnet-4', display_name: 'Claude Sonnet 4' }, { display_name: 'no-id' }] })]);
    vi.stubGlobal('fetch', fetchMock);

    const client = new AnthropicClient(anthropic);
    expect(await client.listModels()).toEqual([{ id: 'claude-sonnet-4', name: 'Claude Sonnet 4' }]);
  });
});
