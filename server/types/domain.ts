export type AgeGroup = 'adult' | 'child' | 'infant';
export type PublicationState = 'draft' | 'approved';
export type IncidentSeverity = 'low' | 'med' | 'high';
export type IncidentStatus = 'reported' | 'in_progress' | 'resolved' | 'cancelled';

export interface PublicationStatus {
  status: PublicationState;
  reviewer: string | null;
  review_date: string | null;
}

export interface ProtocolReviewer {
  name: string;
  qualification: string;
  institution: string;
  review_date: string;
}

export interface Protocol {
  protocol_id: string;
  emergency_category: string;
  title: string;
  description: string;
  applicable_age_groups: AgeGroup[];
  recognition_questions: Array<{ q: string; type: string }>;
  observable_symptoms: string[];
  immediate_safety_warnings: string[];
  ordered_instructions: Array<{
    step: number;
    instruction: string;
    rationale: string;
    must_not_skip: boolean;
  }>;
  actions_to_avoid: string[];
  escalation_conditions: Array<{ condition: string; action: string }>;
  equipment_requirements: Array<{ item: string; optional: boolean }>;
  approved_alternatives: Array<{ standard: string; alternative: string }>;
  follow_up_requirements: string[];
  source_references: Array<{
    source: string;
    document: string;
    section: string;
    url: string;
    licence: string;
    citation: string;
  }>;
  reviewer: ProtocolReviewer;
  version: string;
  last_review_date: string;
  publication_status: PublicationStatus;
  age_specific_pathways?: Partial<Record<AgeGroup, string>>;
  _warning?: string;
}

export interface Classification {
  category: string;
  confidence: number;
  source: 'llm' | 'rag_override' | 'rag_fallback' | 'none';
  intent: 'medical_or_emergency' | 'general_nonmedical';
  unsupported_category: string | null;
  llm_used: boolean;
  llm_attempts: number;
  llm_errors: string[];
  rag_score: number;
  rag_candidates: Array<{ protocol_id: string; category: string; score: number }>;
}

export interface SafetyResult {
  life_threatening_signals: string[];
  must_escalate: boolean;
  escalation_reason: string | null;
  escalation_message: string | null;
  flags: string[];
}

export interface MediaCatalogReviewer {
  name: string;
  credentials: string;
  review_date: string;
  watched_final_video: boolean;
}

export interface MediaCatalogRecord {
  id: string;
  status: 'CLEARED' | 'NOT_CLEARED';
  file_sha256: string | null;
  reviewer: MediaCatalogReviewer | null;
  source: { title: string; url: string } | null;
  licence: { name: string; url: string } | null;
}

export interface Incident {
  id: string;
  ownerId: string;
  createdAt: number;
  updatedAt: number;
  type: string;
  severity: IncidentSeverity;
  location: string;
  lat: number | null;
  lng: number | null;
  victims: number;
  description: string;
  status: IncidentStatus;
}

export interface Reminder {
  id: string;
  ownerId: string;
  createdAt: number;
  title: string;
  emergencyType: string;
  dueAt: number;
  delivered: boolean;
}

export interface Session {
  id: string;
  ownerId: string;
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

export interface DoctorRequest {
  message: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  context?: Record<string, unknown>;
  preferences?: Record<string, unknown>;
}

export interface AnalyzeRequest {
  image: string;
  prompt?: string;
}

export interface IncidentCreateRequest {
  type?: string;
  severity?: IncidentSeverity;
  location?: string;
  lat?: number;
  lng?: number;
  victims?: number;
  description?: string;
}

export type IncidentUpdateRequest = Partial<Omit<IncidentCreateRequest, 'type'>> & {
  status?: IncidentStatus;
};

export interface ReminderCreateRequest {
  title?: string;
  emergencyType?: string;
  dueAt?: number;
}

export interface ApiErrorResponse {
  error: string;
}

export interface IncidentListResponse {
  count: number;
  incidents: Array<Omit<Incident, 'ownerId'>>;
}

export interface ReminderListResponse {
  count: number;
  reminders: Array<Omit<Reminder, 'ownerId'>>;
}

export interface DeleteOwnerDataResponse {
  deleted: {
    incidents: number;
    reminders: number;
    sessions: number;
  };
}
