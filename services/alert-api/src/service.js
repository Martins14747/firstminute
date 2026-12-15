import {
  createHash, randomUUID, randomBytes, scryptSync, timingSafeEqual,
} from 'node:crypto';
import { z } from 'zod';
import {
  createTotpSecret, hashPassword, issueAgencyToken, issuePlatformToken,
  matchingTotpCounter, verifyPassword,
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
const LocationUpdateSchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  state: z.string().trim().min(2).max(80),
  lga: z.string().trim().min(2).max(80),
}).strict();
const SecurityReportLocationSchema = LocationUpdateSchema.extend({
  accuracyMeters: z.number().finite().min(0).optional(),
});
const SecurityReportSchema = z.object({
  deviceId: z.string().min(1).max(100),
  consent: z.literal(true),
  description: z.string().trim().min(10).max(1000),
  location: SecurityReportLocationSchema,
  idempotencyKey: z.string().min(1).max(100),
}).strict();
const AgencyUserCreateSchema = z.object({
  agencyId: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/),
  username: z.string().trim().min(3).max(64).regex(/^[A-Za-z0-9._-]+$/)
    .transform((username) => username.toLowerCase()),
  password: z.string().min(12).max(256),
  role: z.enum(['dispatcher', 'supervisor', 'admin']),
}).strict();
const SECURITY_REPORT_RETENTION_MS = 7 * 24 * 60 * 60_000;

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
    deviceId: alert.deviceId,
    type: alert.type,
    createdAt: alert.createdAt,
    lat: alert.lat,
    lng: alert.lng,
    state: alert.state,
    lga: alert.lga,
    agencyId: alert.agencyId,
    escalated: alert.escalated,
    acceptedAt: alert.acceptedAt,
    cancelledAt: alert.cancelledAt,
    status: alert.status,
    supervisorFlaggedAt: alert.supervisorFlaggedAt,
  };
}

function publicSecurityReport(report) {
  return {
    id: report.id,
    description: report.description,
    lat: report.lat,
    lng: report.lng,
    accuracyMeters: report.accuracyMeters ?? null,
    state: report.state,
    lga: report.lga,
    createdAt: report.createdAt,
  };
}

export class AlertService {
  constructor({
    repository,
    pubsub,
    sms,
    escalationTimeoutMs = 45_000,
    retryBaseMs = 1000,
    now = Date.now,
    liveKit = null,
    agencyTokenSecret = 'local-agency-token-secret-change-before-deploy',
    logger = (entry) => process.stdout.write(`${JSON.stringify(entry)}\n`),
  }) {
    this.repository = repository;
    this.pubsub = pubsub;
    this.sms = sms;
    this.escalationTimeoutMs = escalationTimeoutMs;
    this.retryBaseMs = retryBaseMs;
    this.now = now;
    this.liveKit = liveKit;
    this.agencyTokenSecret = agencyTokenSecret;
    this.logger = logger;
    this.viewAuditCooldownMs = 60_000;
    this.lastViewAuditAt = new Map();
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

    await this.dispatchPushEvents(alert.id, candidates);
    if (!candidates.length) {
      await this.publish('agency:unassigned', { type: 'unassigned', alertId: alert.id });
      this.logger({ event: 'alert_unrouted', alertType: type });
    } else {
      this.logger({ event: 'alert_created', alertType: type });
    }
    return publicAlert(alert);
  }

  async createSecurityReport(input) {
    const parsed = SecurityReportSchema.safeParse(input);
    if (!parsed.success) throw new TypeError('invalid security report');
    const { description, idempotencyKey, location } = parsed.data;
    const now = this.now();
    const existing = await this.repository.findSecurityReportByIdempotency(
      input.deviceId, idempotencyKey, now,
    );
    if (existing) {
      return { ...publicSecurityReport(existing), routed: true };
    }
    const candidates = await this.repository.findEligibleAgencies(
      'security', location.state, location.lga,
    );
    if (!candidates.length) {
      this.logger({ event: 'security_report_unrouted' });
      return { routed: false };
    }
    const result = await this.repository.createSecurityReport({
      id: randomUUID(),
      deviceId: input.deviceId,
      idempotencyKey,
      description,
      lat: location.lat,
      lng: location.lng,
      accuracyMeters: location.accuracyMeters ?? null,
      state: location.state,
      lga: location.lga,
      consentedAt: new Date(now),
      createdAt: new Date(now),
      expiresAt: new Date(now + SECURITY_REPORT_RETENTION_MS),
    }, candidates, now);
    if (result.created) {
      for (const candidate of candidates) {
        await this.publish(`agency:${candidate.id}`, {
          type: 'report-created',
          reportId: result.report.id,
        });
      }
      this.logger({
        event: 'security_report_created',
        routed: true,
      });
    }
    return {
      ...publicSecurityReport(result.report),
      routed: true,
    };
  }

  async listSecurityReports(principal) {
    return this.repository.listSecurityReportsForAgency(principal.agencyId, this.now());
  }

  async cancelAlert(alertId, deviceId, pin) {
    const alert = await this.repository.findActiveAlert(alertId);
    const setup = await this.repository.getDeviceSetup(deviceId);
    if (!alert || alert.deviceId !== deviceId || !setup || alert.cancelledAt) {
      return { accepted: false };
    }
    if (verifyPin(pin, setup.duress_pin_hash)) {
      const flagged = await this.repository.setDuress(alertId, deviceId, this.now());
      if (!flagged) return { accepted: false };
      for (const candidate of alert.routeCandidates || []) {
        const published = await this.publish(
          `agency:${candidate.id}`, { type: 'alert-updated', alertId },
        );
        if (published) {
          await this.repository.markAgencyPushDelivered(
            alertId, candidate.id, 'alert-updated', this.now(),
          );
        }
      }
      return { accepted: true };
    }
    if (!verifyPin(pin, setup.cancel_pin_hash)) return { accepted: false };
    const cancelled = await this.repository.cancelAlert(alertId, deviceId, this.now());
    if (!cancelled) return { accepted: false };
    for (const candidate of alert.routeCandidates || []) {
      const published = await this.publish(`agency:${candidate.id}`, { type: 'cancelled', alertId });
      if (published) {
        await this.repository.markAgencyPushDelivered(alertId, candidate.id, 'cancelled', this.now());
      }
    }
    this.logger({ event: 'alert_cancelled', alertType: alert.type });
    return { accepted: true };
  }

  async acceptAlert(alertId, principal) {
    const alert = await this.repository.getAlertForAgency(alertId, principal.agencyId);
    if (!alert) return this.repository.acceptAlert(alertId, principal, this.now());
    const accepted = await this.repository.acceptAlert(alertId, principal, this.now());
    if (!accepted) return false;
    for (const candidate of alert.routeCandidates || []) {
      const eventType = candidate.id === principal.agencyId ? 'accepted' : 'accepted-elsewhere';
      const published = await this.publish(`agency:${candidate.id}`, { type: eventType, alertId });
      if (published) {
        await this.repository.markAgencyPushDelivered(alertId, candidate.id, eventType, this.now());
      }
    }
    return true;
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

  async authenticatePlatform(username, password, code) {
    const user = await this.repository.getPlatformUser(username.trim().toLowerCase());
    if (!user || !user.enabled || !verifyPassword(password, user.password_hash)) return null;
    const counter = matchingTotpCounter(user.totp_secret, code, this.now());
    if (counter === null || !(await this.repository.consumePlatformTotpCounter(user.id, counter))) {
      return null;
    }
    const principal = {
      userId: user.id,
      role: 'superadmin',
      ...(user.email ? { email: user.email } : {}),
      ...(user.display_name ? { displayName: user.display_name } : {}),
    };
    return {
      principal,
      token: issuePlatformToken(principal, this.agencyTokenSecret, this.now()),
    };
  }

  async listPlatformAgencies() {
    return this.repository.listAgencies();
  }

  async listPlatformAgencyUsers() {
    return this.repository.listAgencyUsers();
  }

  async createPlatformAgencyUser(input) {
    const parsed = AgencyUserCreateSchema.safeParse(input);
    if (!parsed.success) {
      throw Object.assign(new TypeError('invalid_agency_user'), { status: 400 });
    }
    const { agencyId, username, password, role } = parsed.data;
    const agency = await this.repository.getAgency(agencyId);
    if (!agency || !agency.enabled) {
      throw Object.assign(new Error('agency_unavailable'), { status: 400 });
    }
    if (await this.repository.getAgencyUser(username)
        || await this.repository.getPlatformUser(username)) {
      throw Object.assign(new Error('username_unavailable'), { status: 409 });
    }

    const id = randomUUID();
    const totpSecret = createTotpSecret();
    const label = encodeURIComponent(`FirstMinute:${username}`);
    const query = new URLSearchParams({
      secret: totpSecret,
      issuer: 'FirstMinute',
      algorithm: 'SHA1',
      digits: '6',
      period: '30',
    });
    try {
      await this.repository.createAgencyUser({
        id,
        agencyId,
        username,
        passwordHash: hashPassword(password),
        totpSecret,
        role,
      });
    } catch (error) {
      if (error.code === '23505') {
        throw Object.assign(new Error('username_unavailable'), { status: 409 });
      }
      throw error;
    }
    return {
      id,
      username,
      agencyId,
      agencyName: agency.name,
      role,
      totpSecret,
      otpauthUri: `otpauth://totp/${label}?${query}`,
    };
  }

  async closeAlert(alertId, principal, outcome = 'closed') {
    return this.repository.closeAlert(alertId, principal, outcome, this.now());
  }

  async getAlert(alertId, principal) {
    const alert = await this.repository.getAlertForAgency(alertId, principal.agencyId);
    if (alert) await this.recordAlertView(alertId, principal);
    return alert;
  }

  async listAlerts(principal) {
    const alerts = await this.repository.listAlertsForAgency(principal.agencyId);
    for (const alert of alerts) await this.recordAlertView(alert.id, principal);
    return alerts;
  }

  async recordAlertView(alertId, principal) {
    const key = `${principal.userId}:${alertId}`;
    const now = this.now();
    const lastView = this.lastViewAuditAt.get(key);
    if (lastView !== undefined && now - lastView < this.viewAuditCooldownMs) return;
    await this.repository.recordDispatcherAttempt(alertId, principal, 'view', now);
    this.lastViewAuditAt.set(key, now);
  }

  async updateAlertLocation(alertId, deviceId, location) {
    const parsed = LocationUpdateSchema.safeParse(location);
    if (!parsed.success) throw new TypeError('invalid location update');
    const alert = await this.repository.findActiveAlert(alertId);
    if (!alert || alert.deviceId !== deviceId || alert.cancelledAt) return false;
    const updated = await this.repository.updateAlertLocation(
      alertId, deviceId, parsed.data, this.now(),
    );
    if (!updated) return false;
    for (const candidate of alert.routeCandidates || []) {
      const published = await this.publish(
        `agency:${candidate.id}`, { type: 'alert-updated', alertId },
      );
      if (published) {
        await this.repository.markAgencyPushDelivered(
          alertId, candidate.id, 'alert-updated', this.now(),
        );
      }
    }
    return true;
  }

  async requestMediaToken(alertId, principal) {
    const alert = await this.repository.getAlertForAgency(alertId, principal.agencyId);
    if (!alert?.acceptedAt || alert.status !== 'active' || alert.cancelledAt) {
      await this.repository.recordDispatcherAttempt(
        alertId, principal, 'media-token-denied', this.now(),
      );
      return null;
    }
    if (!this.liveKit) {
      throw Object.assign(new Error('LiveKit Cloud is not configured on the alert API'), {
        code: 'media_provider_not_configured',
        status: 503,
      });
    }
    await this.repository.recordDispatcherAction(alertId, principal, 'media-token-requested', this.now());
    const requestId = randomUUID();
    const createdAt = this.now();
    const expiresAt = createdAt + 60_000;
    await this.repository.createMediaToken({
      id: requestId,
      alertId,
      agencyId: principal.agencyId,
      dispatcherId: principal.userId,
      tokenHash: createHash('sha256').update(randomBytes(32)).digest('hex'),
      expiresAt,
      createdAt,
    });
    return { requestId, expiresAt };
  }

  async getPendingMediaRequest(alertId, deviceId) {
    const alert = await this.repository.findActiveAlert(alertId);
    if (!alert || alert.deviceId !== deviceId || alert.status !== 'active' || alert.cancelledAt) {
      return null;
    }
    const requests = await this.repository.listMediaTokens(alertId);
    const pending = requests
      .filter((request) => request.deviceResponse === 'pending'
        && new Date(request.expiresAt).getTime() > this.now())
      .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())[0];
    if (!pending) return null;
    return {
      requestId: pending.id,
      requestedAt: pending.createdAt,
      expiresAt: pending.expiresAt,
    };
  }

  async getDeviceMediaStatus(alertId, deviceId) {
    const alert = await this.repository.findActiveAlert(alertId);
    if (!alert || alert.deviceId !== deviceId || alert.cancelledAt) {
      return { alertActive: false, request: null };
    }
    const requests = await this.repository.listMediaTokens(alertId);
    const latest = requests
      .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())[0];
    if (!latest) return { alertActive: true, request: null };
    const expired = latest.deviceResponse === 'pending'
      && new Date(latest.expiresAt).getTime() <= this.now();
    return {
      alertActive: true,
      request: {
        requestId: latest.id,
        requestedAt: latest.createdAt,
        expiresAt: latest.expiresAt,
        status: expired ? 'expired' : latest.deviceResponse || 'pending',
      },
    };
  }

  async respondToMediaRequest(alertId, requestId, deviceId, decision) {
    if (!['accepted', 'declined'].includes(decision)) {
      throw new TypeError('invalid media consent decision');
    }
    if (decision === 'accepted' && !this.liveKit) {
      throw Object.assign(new Error('LiveKit Cloud is not configured on the alert API'), {
        code: 'media_provider_not_configured',
        status: 503,
      });
    }
    const token = decision === 'accepted'
      ? await this.liveKit.createParticipantToken({ alertId, role: 'device' })
      : null;
    const updated = await this.repository.updateMediaRequestResponse({
      alertId,
      requestId,
      deviceId,
      response: decision,
      now: this.now(),
    });
    if (!updated) return null;
    return decision === 'accepted' ? { accepted: true, ...token } : { accepted: false };
  }

  async stopDeviceMediaRequest(alertId, requestId, deviceId) {
    return this.repository.updateMediaRequestResponse({
      alertId,
      requestId,
      deviceId,
      response: 'stopped',
      now: this.now(),
    });
  }

  async getMediaRequestStatus(alertId, principal) {
    const alert = await this.repository.getAlertForAgency(alertId, principal.agencyId);
    if (!alert?.acceptedAt || alert.status !== 'active' || alert.cancelledAt) return null;
    const requests = await this.repository.listMediaTokens(alertId);
    const latest = requests
      .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())[0];
    if (!latest) return { request: null };
    const expired = latest.deviceResponse === 'pending'
      && new Date(latest.expiresAt).getTime() <= this.now();
    return {
      request: {
        requestId: latest.id,
        requestedAt: latest.createdAt,
        expiresAt: latest.expiresAt,
        status: expired ? 'expired' : latest.deviceResponse || 'pending',
      },
    };
  }

  async createAgencyMediaSession(alertId, requestId, principal) {
    if (!this.liveKit) {
      throw Object.assign(new Error('LiveKit Cloud is not configured on the alert API'), {
        code: 'media_provider_not_configured',
        status: 503,
      });
    }
    const alert = await this.repository.getAlertForAgency(alertId, principal.agencyId);
    if (!alert?.acceptedAt || alert.status !== 'active' || alert.cancelledAt) return null;
    const requests = await this.repository.listMediaTokens(alertId);
    const request = requests.find((item) => item.id === requestId
      && item.agencyId === principal.agencyId
      && item.deviceResponse === 'accepted');
    if (!request) return null;
    const token = await this.liveKit.createParticipantToken({ alertId, role: 'agency' });
    await this.repository.recordDispatcherAction(
      alertId, principal, 'media-session-joined', this.now(),
    );
    return token;
  }

  async stopAgencyMediaRequest(alertId, requestId, principal) {
    const alert = await this.repository.getAlertForAgency(alertId, principal.agencyId);
    if (!alert?.acceptedAt || alert.status !== 'active' || alert.cancelledAt) return false;
    const stopped = await this.repository.stopMediaRequestForAgency({
      alertId,
      requestId,
      agencyId: principal.agencyId,
      now: this.now(),
    });
    if (stopped) {
      await this.repository.recordDispatcherAction(
        alertId, principal, 'media-session-stopped', this.now(),
      );
    }
    return stopped;
  }

  async escalateOverdue() {
    const overdue = await this.repository.listOverdueAlerts(this.now());
    let rerouted = 0;
    for (const alert of overdue) {
      const candidates = Array.isArray(alert.routeCandidates) ? alert.routeCandidates : [];
      const hotlineIndex = candidates.findIndex((candidate) => candidate.role === 'hotline');
      const nextIndex = hotlineIndex >= 0 ? hotlineIndex : alert.routeIndex + 1;
      const next = candidates[nextIndex];
      if (!next) continue;
      const changed = await this.repository.rerouteAlert(
        alert.id,
        next,
        nextIndex,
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

  async flagOverdueAlerts(maxOpenMs = 24 * 60 * 60_000) {
    if (!Number.isSafeInteger(maxOpenMs) || maxOpenMs < 60_000) {
      throw new TypeError('supervisor flag threshold must be at least one minute');
    }
    const flagged = await this.repository.flagOverdueAlerts(
      this.now() - maxOpenMs, this.now(),
    );
    for (const alert of flagged) {
      if (alert.agency_id) {
        await this.publish(`agency:${alert.agency_id}`, {
          type: 'supervisor-flagged',
          alertId: alert.id,
        });
      }
    }
    return flagged.length;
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
