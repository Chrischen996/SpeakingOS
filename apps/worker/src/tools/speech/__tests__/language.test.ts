import { afterEach, describe, expect, it } from 'vitest';
import { languageName, normalizeLanguage } from '../language.js';

describe('normalizeLanguage', () => {
  it('folds case, underscores and region subtags to the ISO code', () => {
    expect(normalizeLanguage('es')).toBe('es');
    expect(normalizeLanguage('ES')).toBe('es');
    expect(normalizeLanguage('pt-BR')).toBe('pt');
    expect(normalizeLanguage('pt_BR')).toBe('pt');
    expect(normalizeLanguage(' zh-Hans ')).toBe('zh');
  });

  it('treats empty / auto / detect as "let the service decide"', () => {
    expect(normalizeLanguage('')).toBe('');
    expect(normalizeLanguage('auto')).toBe('');
    expect(normalizeLanguage('detect')).toBe('');
    expect(normalizeLanguage(null)).toBe('');
    expect(normalizeLanguage(undefined)).toBe('');
  });

  it('rejects anything that is not an ISO 639-1-ish code', () => {
    expect(() => normalizeLanguage('english!')).toThrow(/unknown language/);
    expect(() => normalizeLanguage('e')).toThrow(/unknown language/);
    expect(() => normalizeLanguage('123')).toThrow(/unknown language/);
  });
});

describe('languageName', () => {
  it('names known languages for prompt-based providers', () => {
    expect(languageName('es')).toBe('Spanish');
    expect(languageName('zh')).toBe('Chinese');
    expect(languageName('en')).toBe('English');
  });

  it('falls back to the code itself', () => {
    expect(languageName('xx')).toBe('xx');
    expect(languageName('auto')).toBe('');
  });
});

afterEach(() => {
  // No env is mutated by this file; kept for symmetry with sibling suites.
});
