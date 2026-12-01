import { randomUUID, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  issueAgencyToken, matchingTotpCounter, verifyPassword,
} from './agency-auth.js';

const SetupSchema = z.object({
  deviceId: z.string().min(1).max(100),
  consent: z.literal(true),
  state: z.string().trim().min(2).max(80),
  lga: z.string().trim().min(2).max(80),
  contacts: z.array(z.object({
    id: z.string().min(1).max(80).optional(),
    name: z.string().trim().min(1).max(80),
    phone: z.string().trim().regex(/^\+?[0-9 ()-]{7,24}$/),
  }).strict()).max(5),
  pin: z.string().regex(/^\d{4,8}$/),
  duressPin: z.string().regex(/^\d{4,8}$/),
}).strict();

const AlertSchema = z.object({
  deviceId: z.string().min(1).max(100),
  tapCount: z.union([z.literal(3), z.literal(4)]),
  location: z.object({
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180),
    state: z.string().trim().min(2).max(80),
    lga: z.string().trim().min(2).max(80),
  }).strict(),
  idempotencyKey: z.string().min(1).max(100),
}).strict();

export function classifyTapCount(tapCount) {
  if (tapCount === 3) return 'security';
  if (tapCount === 4) return 'medical';
  throw new TypeError('invalid alert trigger');
}

function hashPin(pin) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(pin, salt, 32).toString('hex')}`;
}

function verifyPin(pin, encoded) {
  const [saltHex, hashHex] = String(encoded || '').split(':');
  if (!saltHex || !hashHex || !/^[a-f0-9]{32}$/.test(saltHex) || !/^[a-f0-9]{64}$/.test(hashHex)) {
    return false;
  }
  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(pin, Buffer.from(saltHex, 'hex'), 32);
  return timingSafeEqual(actual, expected);
}

function publicAlert(alert) {
  return {
    id: alert.id,
    type: alert.type,
    createdAt: alert.createdAt,
    lat: alert.lat,
    lng: alert.lng,
    state: alert.state,
    lga: alert.lga,
    agencyId: alert.agencyId,
    escalated: alert.escalated,
    acceptedAt: alert.acceptedAt,
    duress: alert.duress,
  };
}

export class AlertService {
  constructor({
    repository,
    pubsub,
    sms,
    escalationTimeoutMs = 30_000,
    retryBaseMs = 1000,
    now = Date.now,
    mediaTokenSecret = 'local-media-token-secret-change-before-deploy',
    agencyTokenSecret = 'local-agency-token-secret-change-before-deploy',
    logger = (entry) => process.stdout.write(`${JSON.stringify(entry)}\n`),
  }) {
    this.repository = repository;
    this.pubsub = pubsub;
    this.sms = sms;
    this.escalationTimeoutMs = escalationTimeoutMs;
    this.retryBaseMs = retryBaseMs;
    this.now = now;
    this.mediaTokenSecret = mediaTokenSecret;
    this.agencyTokenSecret = agencyTokenSecret;
    this.logger = logger;
  }

  async saveDeviceSetup(input) {
    const parsed = SetupSchema.safeParse(input);
    if (!parsed.success || parsed.data.pin === parsed.data.duressPin) {
      throw new TypeError('invalid distress setup');
    }
    const contacts = parsed.data.contacts.map((contact) => ({
      ...contact,
      id: contact.id || randomUUID(),
    }));
    await this.repository.saveDeviceSetup({
      deviceId: input.deviceId,
      consentedAt: this.now(),
      state: parsed.data.state,
      lga: parsed.data.lga,
      cancelPinHash: hashPin(parsed.data.pin),
      duressPinHash: hashPin(parsed.data.duressPin),
      contacts,
    });
    return {
      consented: true,
      contacts: contacts.map(({ id, name }) => ({ id, name })),
      state: parsed.data.state,
      lga: parsed.data.lga,
    };
  }

  async getDeviceSetup(deviceId) {
    const setup = await this.repository.getDeviceSetup(deviceId);
    if (!setup) return { consented: false, contacts: [] };
    return {
      consented: Boolean(setup.consented_at),
      state: setup.jurisdiction_state,
      lga: setup.jurisdiction_lga,
      contacts: setup.contacts.map(({ id, name, phone }) => ({ id, name, phone })),
    };
  }

  async createAlert(input) {
    const parsed = AlertSchema.safeParse(input);
    if (!parsed.success) throw new TypeError('invalid alert');
    const existing = await this.repository.findAlertByIdempotency(input.deviceId, parsed.data.idempotencyKey);
    if (existing) return publicAlert(existing);
    const setup = await this.repository.getDeviceSetup(input.deviceId);
    if (!setup?.consented_at) throw new TypeError('distress consent required');
    const { location, idempotencyKey } = parsed.data;
    const type = classifyTapCount(parsed.data.tapCount);
    const candidates = await this.repository.findEligibleAgencies(type, location.state, location.lga);
    const now = this.now();
    const alert = await this.repository.createAlert({
      id: randomUUID(),
      deviceId: input.deviceId,
      idempotencyKey,
      type,
      lat: location.lat,
      lng: location.lng,
      state: location.state,
      lga: location.lga,
    }, candidates, setup.contacts, now, now + this.escalationTimeoutMs);

    await this.dispatchPushEvents(alert.id, candidates.slice(0, 1));
    if (!candidates.length) {
      await this.publish('agency:unassigned', { type: 'unassigned', alertId: alert.id });
      this.logger({ event: 'alert_unrouted', alertType: type });
    } else {
      this.logger({ event: 'alert_created', alertType: type });
    }
    return publicAlert(alert);
  }

  async cancelAlert(alertId, deviceId, pin) {
    const alert = await this.repository.findActiveAlert(alertId);
    const setup = await this.repository.getDeviceSetup(deviceId);
    if (!alert || alert.deviceId !== deviceId || !setup) {
      return { accepted: false, duress: false };
    }
    if (verifyPin(pin, setup.duress_pin_hash)) {
      const flagged = await this.repository.setDuress(alertId, deviceId);
      if (!flagged) return { accepted: false, duress: false };
      for (const candidate of alert.routeCandidates || []) {
        const published = await this.publish(`agency:${candidate.id}`, { type: 'duress', alertId });
        if (published) {
          await this.repository.markAgencyPushDelivered(alertId, candidate.id, 'duress', this.now());
        }
      }
      this.logger({ event: 'alert_duress_pin', alertType: alert.type });
      return { accepted: true, duress: true };
    }
    if (!verifyPin(pin, setup.cancel_pin_hash)) return { accepted: false, duress: false };
    const closed = await this.repository.cancelAlert(alertId, deviceId, this.now());
    if (!closed) return { accepted: false, duress: false };
    for (const candidate of alert.routeCandidates || []) {
      const published = await this.publish(`agency:${candidate.id}`, { type: 'cancelled', alertId });
      if (published) {
        await this.repository.markAgencyPushDelivered(alertId, candidate.id, 'cancelled', this.now());
      }
    }
    this.logger({ event: 'alert_cancelled', alertType: alert.type });
    return { accepted: true, duress: false };
  }

  async acceptAlert(alertId, principal) {
    return this.repository.acceptAlert(alertId, principal, this.now());
  }

  async authenticateAgency(username, password, code) {
    const user = await this.repository.getAgencyUser(username);
    if (!user || !user.enabled || !user.agency_enabled || !verifyPassword(password, user.password_hash)) {
      return null;
    }
    const counter = matchingTotpCounter(user.totp_secret, code, this.now());
    if (counter === null || !(await this.repository.consumeTotpCounter(user.id, counter))) return null;
    const principal = {
      userId: user.id,
      agencyId: user.agency_id,
      role: user.role,
    };
    return {
      principal,
      token: issueAgencyToken(principal, this.agencyTokenSecret, this.now()),
    };
  }

  async closeAlert(alertId, principal, outcome = 'closed') {
    return this.repository.closeAlert(alertId, principal, outcome, this.now());
  }

  async getAlert(alertId, principal) {
    return this.repository.getAlertForAgency(alertId, principal.agencyId);
  }

  async listAlerts(principal) {
    return this.repository.listAlertsForAgency(principal.agencyId);
  }

  async requestMediaToken(alertId, principal) {
    const alert = await this.repository.getAlertForAgency(alertId, principal.agencyId);
    if (!alert?.acceptedAt) {
      await this.repository.recordDispatcherAttempt(
        alertId, principal, 'media-token-denied', this.now(),
      );
      return null;
    }
    await this.repository.recordDispatcherAction(alertId, principal, 'media-token-requested', this.now());
    const expiresAt = this.now() + 60_000;
    const payload = Buffer.from(JSON.stringify({
      alertId,
      agencyId: principal.agencyId,
      dispatcherId: principal.userId,
      purpose: 'media-request',
      exp: expiresAt,
    })).toString('base64url');
    const { createHmac } = await import('node:crypto');
    const signature = createHmac('sha256', this.mediaTokenSecret).update(payload).digest('base64url');
    return { token: `${payload}.${signature}`, expiresAt };
  }

  async escalateOverdue() {
    const overdue = await this.repository.listOverdueAlerts(this.now());
    let rerouted = 0;
    for (const alert of overdue) {
      const candidates = Array.isArray(alert.routeCandidates) ? alert.routeCandidates : [];
      const next = candidates[alert.routeIndex + 1];
      if (!next) continue;
      const changed = await this.repository.rerouteAlert(
        alert.id,
        next,
        alert.routeIndex + 1,
        this.now(),
        this.now() + this.escalationTimeoutMs,
      );
      if (!changed) continue;
      rerouted++;
      await this.dispatchPushEvents(alert.id, [next], 'escalated');
      await this.publish(`agency:${alert.agencyId}`, {
        type: 'rerouted', alertId: alert.id, escalated: true,
      });
      this.logger({ event: 'alert_escalated', alertType: alert.type });
    }
    return rerouted;
  }

  async deliverPendingNotifications(limit = 100) {
    const pending = await this.repository.listReadyOutbox(this.now(), limit);
    let delivered = 0;
    for (const item of pending) {
      try {
        if (item.kind.startsWith('sms-')) {
          const to = await this.repository.getDeviceContact(item.device_id, item.contact_id);
          if (!to) {
            await this.repository.markOutboxDelivered(item.id, this.now());
            continue;
          }
          await this.sms.send({
            to,
            type: item.kind === 'sms-cancel' ? 'cancelled' : 'alert',
            alertId: item.alert_id,
          });
        } else if (item.kind === 'alert-push' && item.alert_id) {
          const alert = await this.repository.findActiveAlert(item.alert_id);
          const published = await this.publish(`agency:${item.agency_id}`, {
            type: item.event_type || 'alert',
            alertId: item.alert_id,
            alertType: alert?.type,
            escalated: alert?.escalated || item.event_type === 'escalated',
          });
          if (!published) throw new Error('push delivery failed');
        }
        await this.repository.markOutboxDelivered(item.id, this.now());
        delivered++;
      } catch (error) {
        const delay = Math.min(60_000, this.retryBaseMs * (2 ** item.attempts));
        const errorCode = typeof error?.code === 'string' ? error.code.slice(0, 40) : 'provider_error';
        await this.repository.retryOutbox(
          item.id, item.attempts, this.now() + delay, errorCode,
        );
        this.logger({ event: 'delivery_retry', channel: item.kind.split('-')[0], errorCode });
      }
    }
    return delivered;
  }

  async deleteDeviceData(deviceId) {
    return this.repository.deleteDeviceData(deviceId, this.now());
  }

  async pruneExpiredData(retentionMs) {
    if (!Number.isSafeInteger(retentionMs) || retentionMs < 60_000) {
      throw new TypeError('retention must be at least one minute');
    }
    return this.repository.pruneExpiredData(this.now() - retentionMs, this.now());
  }

  async publish(topic, event) {
    try {
      await this.pubsub.publish(topic, event);
      return true;
    } catch (error) {
      this.logger({
        event: 'push_publish_failed',
        errorCode: typeof error?.code === 'string' ? error.code.slice(0, 40) : 'publish_error',
      });
      return false;
    }
  }

  async dispatchPushEvents(alertId, agencies, type = 'alert') {
    for (const agency of agencies) {
      const published = await this.publish(`agency:${agency.id}`, { type, alertId });
      if (published) {
        await this.repository.markAgencyPushDelivered(alertId, agency.id, type, this.now());
      }
    }
  }
}

export { hashPin, verifyPin };
