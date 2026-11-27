/**
 * Magpie mechanism #3 — model discovery & connectivity probe:
 *   npm run llm:probe -w @speakingos/worker                       # probe LLM_PROVIDER from .env
 *   npm run llm:probe -w @speakingos/worker -- deepseek           # probe a built-in vendor
 *   npm run llm:probe -w @speakingos/worker -- magpie-gw gpt-4o   # probe a custom provider + model
 *
 * For each probe it lists the endpoint's model catalog (magpie's "model
 * discovery") and pings the target model with a 16-token reply.
 */
import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { probeLlm, supportedLlmProviders, type LlmProbeReport } from './index.js';

config({ path: fileURLToPath(new URL('../../../../.env', import.meta.url)) });

const args = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
const provider = args[0] ?? process.env.LLM_PROVIDER ?? 'fake';
const model = args[1];

if (provider === 'fake') {
  console.log('LLM_PROVIDER=fake: nothing to probe. Usage: npm run llm:probe -w @speakingos/worker -- <provider> [model]');
  console.log(`Supported providers: ${supportedLlmProviders().join(', ')}`);
  console.log('Custom gateways: add entries to providers.json (see providers.example.json).');
  process.exit(0);
}

let report: LlmProbeReport;
try {
  report = await probeLlm(provider, model);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.log(`\nProbe failed before running: ${message}`);
  console.log(`Supported providers: ${supportedLlmProviders().join(', ')}`);
  console.log('Custom gateways: add entries to providers.json (see providers.example.json).');
  process.exit(1);
}
console.log(`\nProvider   ${report.provider} (${report.protocol})`);
console.log(`Model      ${report.model}`);
console.log(`Ping       ${report.pingOk ? `OK in ${report.pingMs} ms — "${report.pingReply}"` : `FAILED — ${report.error ?? 'unknown'}`}`);
if (report.models.length > 0) {
  console.log(`\nAvailable models (${report.models.length}):`);
  for (const entry of report.models) console.log(`  - ${entry.id}${entry.name ? `  (${entry.name})` : ''}`);
} else {
  console.log('\nNo model catalog exposed by this endpoint.');
}
console.log(`\nProbe finished: ${report.pingOk ? 'PASS' : 'FAIL'}`);
process.exit(report.pingOk ? 0 : 1);
