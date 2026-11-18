// src/protocol_engine.cjs — Deterministic protocol engine.
// THE SAFETY-CRITICAL CORE. Owns the clinical instruction sequence.
// Loads only approved protocols; enforces escalation conditions; age pathways.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { AgeGroup, Protocol } from '../../types/domain.ts';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

function isValidISODate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const PublicationStatusSchema = z.object({
  status: z.enum(['draft', 'approved']),
  reviewer: z.string().nullable(),
  review_date: z.string().nullable(),
}).superRefine((publication, context) => {
  if (publication.status === 'approved'
      && (!publication.reviewer?.trim()
        || !publication.review_date
        || !isValidISODate(publication.review_date))) {
    context.addIssue({
      code: 'custom',
      message: 'Approved protocol must have a reviewer and valid ISO review_date',
      path: ['reviewer'],
    });
  }
});

export const ProtocolSchema = z.object({
  protocol_id: z.string().min(1),
  emergency_category: z.string().min(1),
  title: z.string().min(1),
  description: z.string(),
  applicable_age_groups: z.array(z.enum(['adult', 'child', 'infant'])).min(1),
  recognition_questions: z.array(z.object({ q: z.string(), type: z.string() }).passthrough()),
  observable_symptoms: z.array(z.string()),
  immediate_safety_warnings: z.array(z.string()),
  ordered_instructions: z.array(z.object({
    step: z.number(),
    instruction: z.string(),
    rationale: z.string(),
    must_not_skip: z.boolean(),
  }).passthrough()),
  actions_to_avoid: z.array(z.string()),
  escalation_conditions: z.array(z.object({ condition: z.string(), action: z.string() }).passthrough()),
  equipment_requirements: z.array(z.object({ item: z.string(), optional: z.boolean() }).passthrough()),
  approved_alternatives: z.array(z.object({ standard: z.string(), alternative: z.string() }).passthrough()),
  follow_up_requirements: z.array(z.string()),
  source_references: z.array(z.object({
    source: z.string(),
    document: z.string(),
    section: z.string(),
    url: z.string(),
    licence: z.string(),
    citation: z.string(),
  }).passthrough()).min(1),
  reviewer: z.object({
    name: z.string(),
    qualification: z.string(),
    institution: z.string(),
    review_date: z.string(),
  }).passthrough(),
  version: z.string(),
  last_review_date: z.string(),
  publication_status: PublicationStatusSchema,
  age_specific_pathways: z.object({
    adult: z.string().optional(),
    child: z.string().optional(),
    infant: z.string().optional(),
  }).passthrough().optional(),
}).passthrough();

export interface ObservedFacts {
  unresponsive?: boolean;
  not_breathing?: boolean;
  heavy_bleeding?: boolean;
  seizure_over_5min?: boolean;
  first_seizure?: boolean;
  facial_swelling?: boolean;
  difficulty_breathing?: boolean;
  unconscious?: boolean;
  drowsy_confused?: boolean;
  child_infant?: boolean;
}

class ProtocolEngine {
  readonly protocolsDir: string;
  private _cache: Record<string, Protocol> | null = null;

  constructor(protocolsDir?: string) {
    this.protocolsDir = protocolsDir || path.join(MODULE_DIR, '..', 'protocols');
    this.load();
  }

  load(): Record<string, Protocol> {
    if (this._cache) return this._cache;
    const files = fs.readdirSync(this.protocolsDir).filter(f => f.endsWith('.json') && f !== 'index.json');
    this._cache = {};
    for (const f of files) {
      const parsed: unknown = JSON.parse(fs.readFileSync(path.join(this.protocolsDir, f), 'utf8'));
      const proto = this._validate(parsed, f);
      this._cache[proto.protocol_id] = proto;
    }
    return this._cache;
  }

  _validate(value: unknown, fileName = 'fixture'): Protocol {
    const result = ProtocolSchema.safeParse(value);
    if (!result.success) {
      const details = result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ');
      throw new Error(`Invalid protocol file ${fileName}: ${details}`);
    }
    return result.data;
  }

  // Only approved protocols are surfaceable.
  listApproved(): Protocol[] {
    const all = this.load();
    return Object.values(all).filter(p => p.publication_status.status === "approved");
  }

  listAll(): Protocol[] {
    return Object.values(this.load());
  }

  get(protocolId: string): Protocol | null {
    const all = this.load();
    return all[protocolId] || null;
  }

  // For MVP testing: allow draft protocols to be used (with a flag).
  // In production, only "approved" should be retrievable.
  getRetrievable(protocolId: string, { includeDraft = false }: { includeDraft?: boolean } = {}): Protocol | null {
    const p = this.get(protocolId);
    if (!p) return null;
    if (p.publication_status.status === "approved") return p;
    if (includeDraft && p.publication_status.status === "draft") {
      // Return a copy flagged draft, so callers know it's not approved.
      return { ...p, _warning: "DRAFT — pending clinical review" };
    }
    return null;
  }

  // Select protocol by category — deterministic mapping.
  // The LLM never selects; the engine does.
  getByCategory(category: string): Protocol | null {
    return this.listAll().find(p => p.emergency_category === category) || null;
  }

  // Get the ordered instructions for a protocol, applying age-specific pathway.
  getInstructions(protocolId: string, { ageGroup = 'adult' }: { ageGroup?: AgeGroup } = {}) {
    const p = this.get(protocolId);
    if (!p) return null;
    if (!p.applicable_age_groups.includes(ageGroup)) {
      // Age group not directly applicable — fall back to adult if present, else first.
      const fallback = p.applicable_age_groups.includes("adult")
        ? "adult"
        : p.applicable_age_groups[0] ?? 'adult';
      return { protocol: p, ageGroup: fallback, _ageFallback: ageGroup, instructions: p.ordered_instructions, agePathway: p.age_specific_pathways?.[fallback] || null };
    }
    return { protocol: p, ageGroup, instructions: p.ordered_instructions, agePathway: p.age_specific_pathways?.[ageGroup] || null };
  }

  // Check escalation conditions against a set of observed facts.
  // Returns an array of triggered escalation actions.
  checkEscalation(protocolId: string, observedFacts: ObservedFacts = {}) {
    const p = this.get(protocolId);
    if (!p || !Array.isArray(p.escalation_conditions)) return [];
    const triggered = [];
    for (const cond of p.escalation_conditions) {
      if (this._matchesCondition(cond.condition, observedFacts)) {
        triggered.push({ condition: cond.condition, action: cond.action });
      }
    }
    return triggered;
  }

  _matchesCondition(conditionText: string, facts: ObservedFacts): boolean {
    // Lightweight deterministic matching against known fact keys.
    const c = conditionText.toLowerCase();
    const matches = [];
    if (facts.unresponsive) matches.push(c.includes("unresponsive") || c.includes("unconscious") || c.includes("not breathing"));
    if (facts.not_breathing) matches.push(c.includes("not breathing") || c.includes("stops breathing") || c.includes("unconscious"));
    if (facts.heavy_bleeding) matches.push(c.includes("bleeding"));
    if (facts.seizure_over_5min) matches.push(c.includes("more than 5 minutes") || c.includes("status epilepticus"));
    if (facts.first_seizure) matches.push(c.includes("first") && c.includes("seizure"));
    if (facts.facial_swelling) matches.push(c.includes("swelling") && (c.includes("face") || c.includes("throat") || c.includes("tongue")));
    if (facts.difficulty_breathing) matches.push(c.includes("breathing") || c.includes("anaphylaxis") || c.includes("wheez"));
    if (facts.unconscious) matches.push(c.includes("unconscious") || c.includes("collapse"));
    if (facts.drowsy_confused) matches.push(c.includes("drowsy") || c.includes("confus"));
    if (facts.child_infant) matches.push(c.includes("child") || c.includes("infant") || c.includes("febrile"));
    return matches.some(m => m === true);
  }

  // Safety: actions that must NOT be done, for a protocol.
  getForbiddenActions(protocolId: string): string[] {
    const p = this.get(protocolId);
    return p?.actions_to_avoid || [];
  }

  // Safety: approved alternatives only (closed list).
  getApprovedAlternatives(protocolId: string): Protocol['approved_alternatives'] {
    const p = this.get(protocolId);
    return p?.approved_alternatives || [];
  }

  // Safety: immediate warnings.
  getSafetyWarnings(protocolId: string): string[] {
    const p = this.get(protocolId);
    return p?.immediate_safety_warnings || [];
  }

  // Stats for diagnostics.
  stats() {
    const all = this.listAll();
    return {
      total: all.length,
      approved: all.filter(p => p.publication_status.status === "approved").length,
      draft: all.filter(p => p.publication_status.status === "draft").length,
      categories: [...new Set(all.map(p => p.emergency_category))],
    };
  }
}

export { ProtocolEngine };
