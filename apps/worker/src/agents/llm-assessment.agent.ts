import type { AssessmentResult } from '@speakingos/shared';
import type { TokenUsage } from '../tools/llm/types.js';
import type { LlmClient } from '../tools/llm/index.js';

export interface AssessmentAgent {
  evaluate(input: { question: string; transcript: string }): Promise<AssessmentResult>;
  readonly provider: string;
  readonly model: string;
  /** Token usage of the last completed evaluate() call, when the provider reports it. */
  readonly lastUsage?: TokenUsage;
}

const schema = {
  type: 'object', additionalProperties: false,
  required: ['scores', 'band_score', 'grammar_comments', 'vocabulary_suggestions', 'native_version', 'band7_version', 'expressions', 'mistakes', 'rationale'],
  properties: {
    scores: { type: 'object', additionalProperties: false, required: ['grammar', 'vocabulary', 'fluency', 'coherence', 'naturalness'], properties: Object.fromEntries(['grammar', 'vocabulary', 'fluency', 'coherence', 'naturalness'].map((key) => [key, { type: 'number', minimum: 0, maximum: 9 }])) },
    band_score: { type: 'number', minimum: 0, maximum: 9 },
    grammar_comments: { type: 'array', items: { type: 'string' }, maxItems: 8 },
    vocabulary_suggestions: { type: 'array', items: { type: 'string' }, maxItems: 8 },
    native_version: { type: 'string' }, band7_version: { type: 'string' }, rationale: { type: 'string' },
    expressions: { type: 'array', maxItems: 5, items: { type: 'object', additionalProperties: false, required: ['text', 'meaning', 'example'], properties: { text: { type: 'string' }, meaning: { type: 'string' }, example: { type: 'string' } } } },
    mistakes: { type: 'array', maxItems: 5, items: { type: 'object', additionalProperties: false, required: ['type', 'span_text', 'correction', 'explanation', 'severity'], properties: { type: { type: 'string', enum: ['grammar', 'vocabulary', 'coherence', 'fluency'] }, span_text: { type: 'string' }, correction: { type: 'string' }, explanation: { type: 'string' }, severity: { type: 'string', enum: ['low', 'medium', 'high'] } } } },
  },
};

/**
 * Provider-agnostic assessment agent: works with any LlmClient
 * (OpenAI, DeepSeek, Moonshot, Zhipu, Qwen, MiniMax, OpenRouter, Ollama,
 * Anthropic, Gemini, or any custom gateway from providers.json).
 */
export class LlmAssessmentAgent implements AssessmentAgent {
  constructor(private readonly client: LlmClient) {}

  get provider(): string {
    return this.client.provider;
  }

  get model(): string {
    return `${this.client.provider}/${this.client.model}`;
  }

  get lastUsage(): TokenUsage | undefined {
    return this.client.lastUsage;
  }

  async evaluate(input: { question: string; transcript: string }): Promise<AssessmentResult> {
    return this.client.chatJson<AssessmentResult>(
      [
        {
          role: 'system',
          content:
            'You are an IELTS Speaking Part 1 coach. Score only the supplied confirmed transcript. Do not claim this is an official IELTS score. Return concise, evidence-based feedback.',
        },
        { role: 'user', content: `Question:\n${input.question}\n\nConfirmed learner answer:\n${input.transcript}` },
      ],
      schema,
      'ielts_assessment',
    );
  }
}
