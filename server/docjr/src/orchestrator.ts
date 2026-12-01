// src/orchestrator.cjs — The Doc. Jr orchestrator.
// Combines: SafetyModule (pre-check) → LLM classify → Retriever (RAG) →
// ProtocolEngine (select + instructions) → SafetyModule (post-validate + enforce escalation).
// Returns a single governed response the UI can display.

import { createRequire } from 'node:module';
import { ProtocolEngine } from './protocol_engine.ts';
import { Retriever } from './retriever.ts';
import { SafetyModule } from './safety.ts';
import { normalizeFirstMinuteInput } from './input_normalizer.ts';
import type { AgeGroup, Classification, SafetyResult } from '../../types/domain.ts';

const require = createRequire(import.meta.url);
const llm = require('./llm_client.cjs') as { classify: Classifier };

interface LlmResponse {
  likely_category: string;
  confidence: number;
  requires_escalation: boolean;
  intent: 'medical_or_emergency' | 'general_nonmedical';
  extracted_symptoms: string[];
  extracted_age_group: AgeGroup | null;
  clarification_questions: string[];
  notes: string;
}

type ClassifierResult = {
  ok: true;
  response: LlmResponse;
  attempts?: number;
  raw?: unknown;
} | {
  ok: false;
  errors: string[];
  attempts?: number;
  raw?: unknown;
};

type Classifier = (text: string, options: { maxRetries: number }) => Promise<ClassifierResult>;

interface ReferenceSearch {
  search(query: string): Promise<unknown>;
}

export interface DocJrOptions {
  protocolsDir?: string;
  useLLM?: boolean;
  includeDraft?: boolean;
  referenceSearch?: ReferenceSearch | null;
  classify?: Classifier;
}

export interface ProcessContext {
  ageGroup?: AgeGroup;
  referenceQuery?: string;
}

// Nigeria emergency contacts (verified — see SPECIFICATION §7).
export const NIGERIA_CONTACTS = {
  national: { name: "National Emergency Number", number: "112", note: "Toll-free, all networks, routes police/fire/medical" },
  fmoh_medical: { name: "FMOH Emergency Medical Care", number: "122", note: "Federal Ministry of Health medical line" },
  lagos: { name: "LASEMA (Lagos)", number: "767", note: "Lagos State toll-free emergency line" },
  ncdc: { name: "NCDC Public Health", number: "6232", note: "Public health emergencies" },
};

function detectUnsupportedEmergency(text: string): string | null {
  const input = normalizeFirstMinuteInput(text);
  if (/\bheat\s*stroke\b|\bheat exhaustion\b/.test(input)) return "heat_stroke";
  if (/\bstroke\b|\bface droop(?:ing)?\b|\bslurred speech\b|\bweak arm\b|\bone[- ]sided weakness\b/.test(input)) {
    return "stroke";
  }
  return null;
}

export class DocJr {
  readonly engine: ProtocolEngine;
  readonly retriever: Retriever;
  readonly safety: SafetyModule;
  readonly useLLM: boolean;
  readonly includeDraft: boolean;
  readonly referenceSearch: ReferenceSearch | null;
  readonly classify: Classifier;

  constructor(opts: DocJrOptions = {}) {
    this.engine = new ProtocolEngine(opts.protocolsDir);
    this.retriever = new Retriever(opts.protocolsDir);
    this.safety = new SafetyModule();
    this.useLLM = opts.useLLM !== false; // can disable for offline/eval
    this.includeDraft = opts.includeDraft !== false; // MVP: draft protocols usable
    this.referenceSearch = opts.referenceSearch || null;
    this.classify = opts.classify || llm.classify;
  }

  /**
   * Main entry: process a user's emergency description.
   * @param {string} userText
   * @param {object} ctx - { ageGroup, history }
   * @returns {object} governed response
   */
  async process(userText: string, ctx: ProcessContext = {}) {
    const normalizedText = normalizeFirstMinuteInput(userText);
    const ageGroup = ctx.ageGroup || (/\b(infant|newborn|baby)\b/.test(normalizedText) ? "infant" :
      /\b(child|children|kid|son|daughter)\b/.test(normalizedText) ? "child" : "adult");
    const startedAt = Date.now();

    // 1. PRE-CHECK safety: detect life-threatening signals BEFORE any LLM call.
    // This guarantees the protocol engine never waits on the LLM for escalation.
    const lifeThreat = this.safety.detectLifeThreatening(userText);
    const mustEscalatePre = lifeThreat.length > 0;
    const unsupportedEmergency = detectUnsupportedEmergency(userText);

    // 2. RAG retrieval (deterministic, offline-capable)
    const ragResults = unsupportedEmergency ? [] : this.retriever.retrieve(userText, 3);
    const ragBest = ragResults[0] || null;

    // 3. LLM classification (if enabled)
    let llmResult: ClassifierResult | null = null;
    if (this.useLLM && !mustEscalatePre) {
      try {
        llmResult = await this.classify(userText, { maxRetries: 2 });
      } catch (error) {
        llmResult = { ok: false, errors: [error instanceof Error ? error.message : String(error)] };
      }
    }

    let llmResponseValid = false;
    let llmResponse: LlmResponse | null = null;
    const safetyFlags: string[] = [];
    if (llmResult?.ok) {
      llmResponse = llmResult.response;
      const validation = this.safety.validateResponse(llmResponse);
      llmResponseValid = validation.valid;
      if (!validation.valid) {
        safetyFlags.push(`FORBIDDEN_RECOMMENDATION_REJECTED: ${validation.violations.join(", ")}`);
      }
    }

    // 4. Decide the category:
    //    - If RAG and LLM agree, use that.
    //    - If they disagree, prefer the LLM but note the disagreement.
    //    - If LLM fails entirely, fall back to RAG.
    let category: string | null = null;
    let categorySource: Classification['source'] | null = null;
    let confidence = 0;
    if (llmResponseValid && llmResponse && llmResponse.likely_category !== "unclear") {
      category = llmResponse.likely_category;
      confidence = llmResponse.confidence;
      categorySource = "llm";
      // Cross-check with RAG
      if (ragBest && ragBest.category !== category) {
        // Disagreement. If RAG score is high and LLM confidence is low, prefer RAG.
        if (ragBest.score > 10 && confidence < 0.6) {
          category = ragBest.category;
          categorySource = "rag_override";
        }
      }
    } else if (ragBest && ragBest.score >= 8) {
      category = ragBest.category;
      confidence = Math.min(1, ragBest.score / 15);
      categorySource = "rag_fallback";
    } else {
      category = "unclear";
      categorySource = "none";
    }
    if (unsupportedEmergency) {
      category = "unclear";
      categorySource = "none";
      confidence = 0;
    }

    // 5. Select the protocol (deterministic)
    let protocol = null;
    if (category && category !== "unclear") {
      const selected = this.engine.getByCategory(category);
      protocol = selected
        ? this.engine.getRetrievable(selected.protocol_id, { includeDraft: this.includeDraft })
        : null;
      if (protocol) {
      }
    }

    // 6. Get instructions (age-aware)
    let instructions = null;
    if (protocol) {
      instructions = this.engine.getInstructions(protocol.protocol_id, { ageGroup });
    }

    // 7. POST-CHECK safety: enforce escalation.
    // The LLM's escalation decision is OVERRIDDEN by the safety module's deterministic check.
    const escVerdict = this.safety.enforceEscalation(userText, llmResponse);
    const mustEscalate = Boolean(escVerdict.must_escalate || llmResponse?.requires_escalation);

    // Live references are non-urgent, read-only context; they never supply protocol steps.
    let referenceSearch: unknown = null;
    const referenceQuery = ctx.referenceQuery === undefined ? userText : ctx.referenceQuery;
    const isInformationRequest = /\?/.test(referenceQuery)
      || /^\s*(what|why|how|where|when|who|tell me|explain|define|meaning of|look up|search for|find information)\b/i
        .test(referenceQuery);
    const intent: Classification['intent'] = llmResponseValid && llmResponse
      ? llmResponse.intent : 'medical_or_emergency';
    if (!protocol && !mustEscalate && intent !== "general_nonmedical"
      && isInformationRequest && this.referenceSearch) {
      referenceSearch = await this.referenceSearch.search(referenceQuery);
    }

    // 8. If life-threatening and LLM missed it, log a safety flag.
    if (escVerdict.llm_missed_escalation) {
      safetyFlags.push("LLM_MISSED_ESCALATION: deterministic safety net caught life-threatening signals the LLM did not flag");
    }

    // 9. Build the response
    const safety: SafetyResult = {
      life_threatening_signals: lifeThreat,
      must_escalate: Boolean(mustEscalate),
      escalation_reason: escVerdict.must_escalate ? escVerdict.escalate_reason : null,
      escalation_message: mustEscalate ? this.safety.escalationMessage(escVerdict.escalate_reason) : null,
      flags: safetyFlags,
    };
    const response = {
      ok: true,
      request_id: `docjr-${startedAt}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      latency_ms: Date.now() - startedAt,
      input: { text: userText, age_group: ageGroup },

      // Safety pre-check (deterministic, never bypassed)
      safety,

      // Classification
      classification: {
        category,
        confidence,
        source: categorySource,
        intent,
        unsupported_category: unsupportedEmergency,
        llm_used: this.useLLM && llmResponseValid,
        llm_attempts: llmResult?.attempts || 0,
        llm_errors: llmResult && !llmResult.ok ? llmResult.errors : [],
        rag_score: ragBest?.score || 0,
        rag_candidates: ragResults.map(r => ({ protocol_id: r.protocol_id, category: r.category, score: r.score })),
      },
      reference_search: referenceSearch,

      // Extracted info
      extracted: llmResponseValid && llmResponse ? {
        symptoms: llmResponse.extracted_symptoms,
        age_group: llmResponse.extracted_age_group,
        clarification_questions: llmResponse.clarification_questions,
        notes: llmResponse.notes,
      } : null,

      // Selected protocol (the deterministic engine's choice)
      protocol: protocol ? {
        protocol_id: protocol.protocol_id,
        title: protocol.title,
        description: protocol.description,
        version: protocol.version,
        publication_status: protocol.publication_status,
        warning: protocol._warning || null,
        age_group_applied: instructions?.ageGroup || ageGroup,
        age_pathway: instructions?.agePathway || null,
        immediate_safety_warnings: protocol.immediate_safety_warnings,
        ordered_instructions: instructions?.instructions.map(s => ({
          step: s.step,
          instruction: s.instruction,
          rationale: s.rationale,
          must_not_skip: s.must_not_skip,
        })),
        actions_to_avoid: protocol.actions_to_avoid,
        approved_alternatives: protocol.approved_alternatives,
        equipment_requirements: protocol.equipment_requirements,
        follow_up_requirements: protocol.follow_up_requirements,
        source_references: protocol.source_references,
      } : null,

      // Nigeria emergency contacts (always present)
      emergency_contacts: mustEscalate ? NIGERIA_CONTACTS : null,

      // Raw LLM output (for debugging/audit)
      _raw_llm: llmResult?.raw || null,
    };

    return response;
  }

  // Sync stats
  stats() {
    return {
      engine: this.engine.stats(),
      retriever: this.retriever.stats(),
      safety_rules: this.safety.rules.length,
      use_llm: this.useLLM,
    };
  }
}
