/**
 * Speech connectivity probe, the counterpart of llm:probe:
 *   npm run speech:probe -w @speakingos/worker                              # probe SPEECH_PROVIDER from .env
 *   npm run speech:probe -w @speakingos/worker -- groq:whisper-large-v3-turbo
 *   npm run speech:probe -w @speakingos/worker -- whisper-local            # loopback Whisper server
 *
 * Sends no audio. whisper-local gets a loopback GET; OpenAI-compatible
 * endpoints get a /models catalog GET; gemini/deepseek report config only.
 */
import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { probeSpeech, supportedSpeechProviders, type SpeechProbeReport } from './index.js';

config({ path: fileURLToPath(new URL('../../../../.env', import.meta.url)) });

const positional = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
const spec = positional[0] ?? process.env.SPEECH_PROVIDER ?? 'fake';

if (spec === 'fake') {
  console.log(
    'SPEECH_PROVIDER=fake: nothing to probe. Usage: npm run speech:probe -w @speakingos/worker -- <vendor>[:<model>]',
  );
  console.log(`Supported providers: ${supportedSpeechProviders().join(', ')}`);
  process.exit(0);
}

let report: SpeechProbeReport;
try {
  report = await probeSpeech(spec);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.log(`\nProbe failed before running: ${message}`);
  process.exit(1);
}
console.log(`\nProvider   ${report.provider}:${report.model}`);
console.log(
  `Endpoint   ${report.baseUrl ?? '(n/a)'} · language "${report.language || 'auto-detect'}"`,
);
console.log(
  `API key    ${report.keyPresent ? 'present' : report.keyRequired ? 'MISSING' : 'not required'}`,
);
console.log(`Probe      ${report.detail}`);
console.log(`\nProbe finished: ${report.ok ? 'PASS' : 'FAIL'}`);
process.exit(report.ok ? 0 : 1);
