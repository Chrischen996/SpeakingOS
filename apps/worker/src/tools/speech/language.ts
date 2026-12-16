/**
 * Speech-to-text language codes, ported from open-skydive's
 * `audio/stt.py` (MIT, Open Skydive contributors).
 *
 * Whisper-style services take the bare ISO 639-1 code; a region subtag
 * ("pt-BR") is folded to its base language, and "" / "auto" means
 * "let the service detect it". Gemini has no language field, so it names
 * the language in its prompt via {@link languageName}.
 */

export const LANGUAGES: Record<string, string> = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  pt: 'Portuguese',
  ar: 'Arabic',
  hi: 'Hindi',
  zh: 'Chinese',
  ja: 'Japanese',
  ko: 'Korean',
  ru: 'Russian',
  it: 'Italian',
  nl: 'Dutch',
  pl: 'Polish',
  tr: 'Turkish',
  uk: 'Ukrainian',
};

const CODE = /^[a-z]{2,3}$/;

/**
 * "es", "ES", "pt-BR", "pt_BR" -> "es", "es", "pt", "pt". "" or "auto" -> "".
 * Throws on anything that is not an ISO 639-1-ish code, so a typo in
 * SPEECH_LANGUAGE fails at startup instead of silently degrading.
 */
export function normalizeLanguage(code: string | null | undefined): string {
  const raw = (code ?? '').trim().toLowerCase().replace('_', '-');
  if (raw === '' || raw === 'auto' || raw === 'detect') return '';
  const base = raw.split('-')[0]!;
  if (!CODE.test(base)) {
    throw new Error(
      `unknown language ${JSON.stringify(code)}: use an ISO 639-1 code such as en, es or pt-BR, or auto`,
    );
  }
  return base;
}

/** Display name for prompt-based providers (Gemini); falls back to the code. */
export function languageName(code: string | null | undefined): string {
  const base = normalizeLanguage(code);
  return LANGUAGES[base] ?? base;
}
