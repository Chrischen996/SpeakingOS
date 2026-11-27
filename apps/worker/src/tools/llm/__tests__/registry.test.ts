import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AnthropicClient, createLlmClient } from '../index.js';
import { BUILTIN_PROVIDERS, clearProviderCache, loadCustomProviders, resolveProvider, providerModel } from '../registry.js';

let tempDir = '';
const savedExplicitFile = process.env.SPEAKINGOS_PROVIDERS_FILE;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'speakingos-llm-'));
  clearProviderCache();
});

afterEach(() => {
  delete process.env.SPEAKINGOS_PROVIDERS_FILE;
  clearProviderCache();
  rmSync(tempDir, { recursive: true, force: true });
});

describe('resolveProvider', () => {
  it('resolves built-in vendors', () => {
    expect(resolveProvider('deepseek')).toBe(BUILTIN_PROVIDERS.find((provider) => provider.name === 'deepseek'));
  });

  it('throws a helpful error for unknown names, listing what is available', () => {
    expect(() => resolveProvider('bogus')).toThrow(/Unknown LLM_PROVIDER "bogus".*deepseek/s);
  });
});

describe('custom provider pool (providers.json)', () => {
  it('loads custom providers from an explicit file', () => {
    const file = join(tempDir, 'providers.json');
    writeFileSync(file, JSON.stringify({ providers: [{ name: 'my-gw', baseUrl: 'http://gw.local/v1', keyEnv: 'MY_GW_KEY' }] }));
    process.env.SPEAKINGOS_PROVIDERS_FILE = file;
    clearProviderCache();
    expect(loadCustomProviders()).toEqual([{ name: 'my-gw', baseUrl: 'http://gw.local/v1', keyEnv: 'MY_GW_KEY', keyRequired: true }]);
  });

  it('fails fast for a malformed explicitly configured file', () => {
    const file = join(tempDir, 'providers.json');
    writeFileSync(file, '{ not valid json');
    process.env.SPEAKINGOS_PROVIDERS_FILE = file;
    clearProviderCache();
    expect(() => loadCustomProviders()).toThrow(/not valid JSON/);
  });

  it('validates entry shape', () => {
    const file = join(tempDir, 'providers.json');
    writeFileSync(file, JSON.stringify({ providers: [{ name: 'no-base-url' }] }));
    process.env.SPEAKINGOS_PROVIDERS_FILE = file;
    clearProviderCache();
    expect(() => loadCustomProviders()).toThrow(/needs at least "name" and "baseUrl"/);
  });
});

describe('providerModel', () => {
  it('prefers an explicit override, then the env var, then the default', () => {
    const deepseek = BUILTIN_PROVIDERS.find((provider) => provider.name === 'deepseek')!;
    expect(providerModel(deepseek)).toBe('deepseek-chat');
    process.env.DEEPSEEK_MODEL = 'from-env';
    expect(providerModel(deepseek)).toBe('from-env');
    expect(providerModel(deepseek, 'from-call')).toBe('from-call');
    delete process.env.DEEPSEEK_MODEL;
  });

  it('throws when no model is available anywhere', () => {
    const def = { name: 'no-default', baseUrl: 'http://x.local/v1', keyRequired: false };
    expect(() => providerModel(def)).toThrow(/No model configured/);
  });
});

describe('createLlmClient', () => {
  it('builds the default wire protocol per provider and honors LLM_PROTOCOL', () => {
    process.env.DEEPSEEK_API_KEY = 'sk-test';
    expect(createLlmClient('deepseek').protocol).toBe('openai-chat');
    process.env.LLM_PROTOCOL = 'anthropic';
    expect(createLlmClient('deepseek')).toBeInstanceOf(AnthropicClient);
    delete process.env.LLM_PROTOCOL;
    delete process.env.DEEPSEEK_API_KEY;
  });

  it('requires LLM_BASE_URL for openai-compatible', () => {
    delete process.env.LLM_BASE_URL;
    expect(() => createLlmClient('openai-compatible')).toThrow(/LLM_BASE_URL/);
  });

  it('rejects fake', () => {
    expect(() => createLlmClient('fake')).toThrow(/FakeAssessmentAgent/);
  });

  it('refuses a key-required vendor without a key', () => {
    delete process.env.LLM_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    expect(() => createLlmClient('deepseek')).toThrow(/Missing API key.*DEEPSEEK_API_KEY/);
  });
});
