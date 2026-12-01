import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Session } from './domain.ts';

export interface RequestWithAuth extends IncomingMessage {
  auth: Session;
}

export type HttpRequest = IncomingMessage & {
  auth?: Session | null;
  agency?: { id: 'police' | 'ambulance' | 'hospital'; role: string } | null;
};

export type HttpResponse = ServerResponse<IncomingMessage> & {
  corsOrigin?: string;
  cspNonce?: string;
  agencyId?: string;
};

export interface RouteParams {
  [key: string]: string;
}

export interface RouteQuery {
  [key: string]: string | string[];
}
