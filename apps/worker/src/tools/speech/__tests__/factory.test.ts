import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSpeechTool, probeSpeech } from '../index.js';
import { FakeSpeechTool } from '../fake.js';
import { LocalWhisperTranscription, LocalSpeechUrlError } from '../whisper-local.js';

const ENV_KEYS = [
  'SPEECH_PROVIDER',
  'SPEECH_LANGUAGE',
  'SPEECH_API_KEY',
  'SPEECH_BASE_URL',
  'SPEECH_MODEL',
  'OPENAI_API_KEY',
  'OPENAI_TRANSCRIPTION_MODEL',
  'GROQ_API_KEY',
  'GROQ_TRANSCRIPTION_MODEL',
  'GEMINI_API_KEY',
  'GEMINI_TRANSCRIPTION_MODEL',
  'DEEPSEEK_API_KEY',
  'WHISPER_LOCAL_BASE_URL',
  'WHISPER_LOCAL_MODEL',
] as const;

let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = {};
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe('createSpeechTool', () => {
  it('defaults to the fake when SPEECH_PROVIDER is unset', async () => {
    const tool = createSpeechTool();
    expect(tool).toBeInstanceOf(FakeSpeechTool);
    const result = await tool.transcribe({ storageKey: 'k', mimeType: 'audio/webm' });
    expect(result.provider).toBe('fake');
    expect(result.text).toContain('coffee');
  });

  it('fake:<text> returns the text after the colon, growing with duration', async () => {
    const tool = createSpeechTool('fake:one two three four five six');
    expect((await tool.transcribe({ storageKey: 'k', mimeType: 'audio/webm' })).text).toBe(
      'one two three four five six',
    );
    expect(
      (await tool.transcribe({ storageKey: 'k', mimeType: 'audio/webm', durationMs: 1000 })).text,
    ).toBe('one two three');
  });

  it('keeps the legacy bare "openai" spelling, model from OPENAI_TRANSCRIPTION_MODEL', () => {
    process.env.OPENAI_API_KEY = 'sk-test';
    process.env.OPENAI_TRANSCRIPTION_MODEL = 'gpt-4o-mini-transcribe';
    const tool = createSpeechTool('openai');
    expect(tool.provider).toBe('openai');
    expect(tool.model).toBe('gpt-4o-mini-transcribe');
  });

  it('spec model wins over env, and resolves every vendor', () => {
    process.env.OPENAI_API_KEY = 'sk';
    process.env.OPENAI_TRANSCRIPTION_MODEL = 'env-model';
    expect(createSpeechTool('openai:spec-model').model).toBe('spec-model');

    process.env.GROQ_API_KEY = 'gsk';
    expect(createSpeechTool('groq').model).toBe('whisper-large-v3-turbo');
    expect(createSpeechTool('groq:distil-whisper-large-v3-en').model).toBe(
      'distil-whisper-large-v3-en',
    );

    process.env.GEMINI_API_KEY = 'gk';
    expect(createSpeechTool('gemini').provider).toBe('gemini');

    process.env.DEEPSEEK_API_KEY = 'dk';
    const deepseek = createSpeechTool('deepseek:asr');
    expect(deepseek.provider).toBe('deepseek');
    expect(deepseek.model).toBe('asr');
  });

  it('openai-compatible needs SPEECH_BASE_URL but no key', () => {
    expect(() => createSpeechTool('openai-compatible:large-v3')).toThrow(
      /requires SPEECH_BASE_URL/,
    );
    process.env.SPEECH_BASE_URL = 'http://127.0.0.1:8000/v1';
    const tool = createSpeechTool('openai-compatible:large-v3');
    expect(tool.provider).toBe('openai-compatible');
    expect(tool.model).toBe('large-v3');
  });

  it('whisper-local is loopback-locked, env-overridable', () => {
    const tool = createSpeechTool('whisper-local');
    expect(tool).toBeInstanceOf(LocalWhisperTranscription);
    expect(tool.model).toBe('whisper-1');
    process.env.WHISPER_LOCAL_BASE_URL = 'http://localhost:9999/v1';
    expect(() => createSpeechTool('whisper-local')).toThrow(LocalSpeechUrlError);
  });

  it('unknown vendors fail fast with the available list', () => {
    expect(() => createSpeechTool('bogus:1')).toThrow(/Unknown SPEECH_PROVIDER "bogus".*groq/s);
  });

  it('rejects a bad SPEECH_LANGUAGE at construction', () => {
    process.env.SPEECH_LANGUAGE = 'english!';
    expect(() => createSpeechTool('fake')).toThrow(/unknown language/);
  });
});

describe('probeSpeech', () => {
  it('reports the fake as ok without any network', async () => {
    const report = await probeSpeech('fake');
    expect(report).toMatchObject({ provider: 'fake', ok: true });
  });

  it('reports a missing key instead of throwing', async () => {
    const report = await probeSpeech('gemini:gemini-2.5-flash');
    expect(report.ok).toBe(false);
    expect(report.detail).toContain('GEMINI_API_KEY');
  });

  it('validates gemini config without sending audio', async () => {
    process.env.GEMINI_API_KEY = 'gk';
    const report = await probeSpeech('gemini:gemini-2.5-flash');
    expect(report).toMatchObject({ provider: 'gemini', ok: true, keyPresent: true });
    expect(report.detail).toContain('no audio was sent');
  });

  it('refuses a non-loopback whisper-local URL in the report', async () => {
    process.env.WHISPER_LOCAL_BASE_URL = 'http://192.168.1.5:8080/v1';
    const report = await probeSpeech('whisper-local');
    expect(report.ok).toBe(false);
    expect(report.detail).toContain('127.0.0.1');
  });
});
