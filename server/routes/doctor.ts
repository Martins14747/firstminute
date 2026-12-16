// routes/doctor.js — POST /api/doctor
// Uses Doc. Jr for triage and renders only deterministic protocol instructions.

import { createRequire } from 'node:module';
import { z } from 'zod';
import { readJSON, sendJSON } from '../lib/http.ts';
import { getEmergency } from '../data/emergencies.js';
import { config, includeDraftProtocols } from '../config.ts';
import { logger } from '../lib/logger.ts';
import { getAIErrorKind } from '../lib/ai.js';
import { DocJr } from '../docjr/src/orchestrator.ts';
import type { HttpRequest, HttpResponse } from '../types/http.ts';

const require = createRequire(import.meta.url);
const { MedlinePlusReferenceSearch } = require('../docjr/src/reference_search.cjs') as {
  MedlinePlusReferenceSearch: new () => { search(query: string): Promise<unknown> };
};
const { converse } = require('../docjr/src/llm_client.cjs') as {
  converse: (
    message: string | undefined,
    options: {
      history: Array<{ role: 'user' | 'assistant'; content: string }>;
      preferences: string;
    },
  ) => Promise<string>;
};

const DoctorBodySchema = z.object({
  message: z.string().max(5000).optional(),
  context: z.string().max(600).optional(),
  preferences: z.string().max(180).optional(),
  history: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string().max(1200),
  }).strict()).max(config.doctorHistoryLimit * 2).optional(),
}).strict();

const docjr = new DocJr({
  useLLM: process.env.FIRSTMINUTE_DOCJR_USE_LLM !== 'false',
  includeDraft: includeDraftProtocols,
  referenceSearch: process.env.FIRSTMINUTE_REFERENCE_LOOKUP === 'false'
    ? null
    : new MedlinePlusReferenceSearch(),
});

type ReferenceResult = { title: string; url: string; summary: string };
type ReferenceSearchResult = {
  status: 'found' | 'no_results' | 'unavailable' | 'no_query';
  results: ReferenceResult[];
};

function isReferenceStatus(value: unknown): value is ReferenceSearchResult['status'] {
  return value === 'found' || value === 'no_results' || value === 'unavailable' || value === 'no_query';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function referenceSearchResult(value: unknown): ReferenceSearchResult | null {
  if (!isRecord(value)
      || !isReferenceStatus(value.status)
      || !Array.isArray(value.results)) return null;
  const results = value.results.flatMap((item): ReferenceResult[] => {
    if (!isRecord(item) || typeof item.title !== 'string' || typeof item.url !== 'string') return [];
    return [{
      title: item.title,
      url: item.url,
      summary: typeof item.summary === 'string' ? item.summary : '',
    }];
  });
  return {
    status: value.status,
    results,
  };
}

function emergencyContactLines(value: unknown): string[] {
  if (!isRecord(value)) return [];
  return Object.values(value).flatMap((contact) => {
    if (!isRecord(contact)
        || typeof contact.name !== 'string' || typeof contact.number !== 'string') return [];
    return [`${contact.name}: ${contact.number}`];
  });
}

export function shouldUseGeneralChat(
  result: Awaited<ReturnType<DocJr['process']>>,
  context = '',
): boolean {
  return result.classification.intent === 'general_nonmedical'
    && result.classification.llm_used === true
    && result.classification.category === 'unclear'
    && !result.classification.unsupported_category
    && !result.protocol
    && !result.safety.must_escalate
    && !context;
}

export function isClearlyGeneralConversation(
  message: string,
  history: Array<{ role: 'user' | 'assistant'; content: string }> = [],
  context = '',
): boolean {
  if (context.trim()) return false;

  const text = `${history.map((turn) => turn.content).join('\n')}\n${message}`.trim();
  if (!text) return false;

  const emergencyOrMedical = /\b(?:emergency|ambulance|bleeding|bleed|blood|wound|burn|chok(?:e|ing)|unconscious|unresponsive|breathing|seizure|convuls|poison|snake|scorpion|fracture|broken|chest pain|heart attack|stroke|allerg|anaphyl|swollen|vomit|dizz|faint|collapse|collapsed|injur(?:y|ed)|pain|symptom|medicine|medication|drug|tablet|pill|dosage|doctor|hospital|clinic|fever|cough|pregnan|headache)\b/i;
  if (emergencyOrMedical.test(text)) return false;

  return /^(?:hi|hello|hey|good (?:morning|afternoon|evening)|how are you|what(?:'s| is) your name|who are you|what can you do|tell me (?:a |about )?(?:joke|fact|story)|weather|what(?:'s| is) the weather|how (?:is|are) the weather|thanks?|thank you|bye|goodbye|what time is it|what day is it|capital of|quiz me|teach me|explain|what does|how does|what is|who is|why is|where is)\b/i
    .test(message.trim());
}

function formatReply(result: Awaited<ReturnType<DocJr['process']>>, draftAllowed: boolean): string {
  const sections = [];

  if (result.safety.must_escalate) {
    sections.push(result.safety.escalation_message);
    sections.push(`**Emergency contacts:** ${emergencyContactLines(result.emergency_contacts).join(' · ')}`);
  }
  sections.push('I’m here with you. Take one slow breath if you can; we’ll go one step at a time.');

  const protocol = result.protocol;
  if (!protocol) {
    if (result.classification.unsupported_category) {
      const emergencyName = result.classification.unsupported_category === 'stroke' ? 'Stroke' : 'Heat stroke';
      sections.push(`${emergencyName} is not yet covered by a Doc. Jr protocol, so I cannot provide protocol instructions.`);
    } else if (!draftAllowed && result.classification.category !== 'unclear') {
      sections.push('A matching first-aid protocol is available, but it has not been approved for production use, so I cannot provide its instructions.');
    } else {
      sections.push('I could not reliably match this to a Doc. Jr protocol. I cannot diagnose or safely give unmatched treatment instructions.');
    }
    sections.push('If you are unsure or this may be an emergency, call 112 now or go to the nearest hospital. Otherwise, describe what happened, the person’s age, and their symptoms.');
    const referenceSearch = referenceSearchResult(result.reference_search);
    if (referenceSearch?.status === 'found') {
      sections.push(`**Trusted reference results** (background information only, not first-aid instructions):\n${referenceSearch.results
        .map((item) => `- [${item.title}](${item.url})${item.summary ? ` — ${item.summary}` : ''}`)
        .join('\n')}`);
    } else if (referenceSearch?.status === 'no_results') {
      sections.push('I couldn’t find a matching MedlinePlus reference. I won’t guess; please contact a health professional for advice.');
    } else if (referenceSearch?.status === 'unavailable') {
      sections.push('I couldn’t reach the trusted medical reference service just now. I won’t guess; please contact a health professional for advice.');
    }
    const questions = result.extracted?.clarification_questions || [];
    if (questions.length) {
      sections.push(`To help identify the right protocol:\n${questions.map((question) => `- ${question}`).join('\n')}`);
    }
    return sections.join('\n\n');
  }

  if (protocol.warning) {
    sections.push(`⚠️ **${protocol.warning} This guidance is draft, has not been clinically reviewed, and is not approved for production use.**`);
  }

  sections.push(`**${protocol.title}** (${protocol.protocol_id}, ${protocol.publication_status.status})`);
  if (protocol.age_pathway) sections.push(`**Age-specific guidance:** ${protocol.age_pathway}`);

  const warnings = protocol.immediate_safety_warnings || [];
  if (warnings.length) {
    sections.push(`**Safety warnings:**\n${warnings.map((warning) => `- ${warning}`).join('\n')}`);
  }

  const instructions = protocol.ordered_instructions || [];
  if (instructions.length) {
    sections.push(`**Steps:**\n${instructions.map((step) => (
      `${step.step}. ${step.instruction}${step.rationale ? `\n   ${step.rationale}` : ''}`
    )).join('\n')}`);
  }

  const alternatives = protocol.approved_alternatives || [];
  if (alternatives.length) {
    sections.push(`**If supplies are unavailable:**\n${alternatives.map((item) => (
      `- ${item.standard}: ${item.alternative}`
    )).join('\n')}`);
  }

  const avoid = protocol.actions_to_avoid || [];
  if (avoid.length) {
    sections.push(`**Do not:**\n${avoid.map((action) => `- ${action}`).join('\n')}`);
  }

  const questions = result.extracted?.clarification_questions || [];
  if (questions.length) {
    sections.push(`**Questions:**\n${questions.map((question) => `- ${question}`).join('\n')}`);
  }

  return sections.join('\n\n');
}

export async function doctorRoute(req: HttpRequest, res: HttpResponse): Promise<void> {
  const body = await readJSON(req, config.maxJsonBytes);
  if (!body.ok) return sendJSON(res, body.status ?? 400, { error: body.error });
  const validation = DoctorBodySchema.safeParse(body.data);
  if (!validation.success) {
    return sendJSON(res, 400, { error: 'invalid request' });
  }

  const data = validation.data;
  const history = data.history ?? [];
  const message = String(data.message || '').trim();
  const context = String(data.context || '').trim();

  if (!message && history.length === 0) {
    return sendJSON(res, 400, { error: 'message required' });
  }

  const contextEmergency = getEmergency(context);
  const contextText = contextEmergency
    ? `Current emergency: ${contextEmergency.name}. ${contextEmergency.what} Danger signs: ${contextEmergency.danger}`
    : context ? `Current emergency context: ${context}` : '';
  const userHistory = history
    .filter((turn) => turn && turn.role === 'user' && turn.content)
    .map((turn) => String(turn.content).trim())
    .filter((content) => content && content !== message)
    .slice(-5);
  const conversationHistory = history
    .filter((turn) => turn && ['user', 'assistant'].includes(turn.role) && typeof turn.content === 'string')
    .slice(-12)
    .map((turn) => ({ role: turn.role, content: turn.content.slice(-1200) }));
  const userText = [contextText, ...userHistory, message].filter(Boolean).join('\n').slice(-6000);
  const preferences = String(data.preferences || '').trim().slice(0, 180);

  try {
    if (isClearlyGeneralConversation(message, conversationHistory, contextText)) {
      const reply = await converse(message, {
        history: conversationHistory,
        preferences,
      });
      logger.info('general conversation request completed');
      return sendJSON(res, 200, {
        reply,
        triage: {
          request_id: null,
          classification: {
            category: 'unclear',
            confidence: 1,
            source: 'local_general_chat',
            unsupported_category: null,
            llm_used: true,
          },
          safety: {
            life_threatening_signals: [],
            must_escalate: false,
            escalation_reason: null,
            escalation_message: null,
            flags: [],
          },
          reference_search: null,
          protocol: null,
        },
      });
    }
    const result = await docjr.process(userText, { referenceQuery: message });
    const referenceSearch = referenceSearchResult(result.reference_search);
    const reply = shouldUseGeneralChat(result, contextText)
      ? await converse(message || userHistory[userHistory.length - 1], {
        history: conversationHistory,
        preferences,
      })
      : formatReply(result, docjr.includeDraft);
    if (referenceSearch?.status === 'unavailable') {
      logger.warn('trusted reference lookup unavailable');
    }
    if (!result.classification.llm_used && result.classification.llm_errors.length) {
      logger.warn('doctor classification used deterministic fallback', {
        errorKind: result.classification.llm_errors[0],
      });
    }
    logger.info('doctor request completed', { latencyMs: result.latency_ms });
    return sendJSON(res, 200, {
      reply,
      triage: {
        request_id: result.request_id,
        classification: {
          category: result.classification.category,
          confidence: result.classification.confidence,
          source: result.classification.source,
          unsupported_category: result.classification.unsupported_category,
          llm_used: result.classification.llm_used,
        },
        safety: result.safety,
        reference_search: referenceSearch
          ? { status: referenceSearch.status, results: referenceSearch.results }
          : null,
        protocol: result.protocol ? {
          protocol_id: result.protocol.protocol_id,
          title: result.protocol.title,
          publication_status: result.protocol.publication_status,
          warning: result.protocol.warning,
          source_references: result.protocol.source_references,
        } : null,
      },
    });
  } catch (error) {
    const errorKind = getAIErrorKind(error);
    logger.error('doctor request failed', { errorKind });
    const status = errorKind === 'configuration' || errorKind === 'credentials'
      || errorKind === 'rate_limit' || errorKind === 'network' || errorKind === 'unavailable'
      ? 503 : errorKind === 'timeout' ? 504 : 502;
    if (errorKind === 'rate_limit') res.setHeader('Retry-After', '30');
    return sendJSON(res, status, { error: 'AI request is temporarily unavailable' });
  }
}
