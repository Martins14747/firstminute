import { randomUUID } from 'node:crypto';

function copy(value) {
  return value == null ? value : structuredClone(value);
}

function publicAlert(alert) {
  if (!alert) return null;
  return {
    ...copy(alert),
    status: alert.cancelledAt ? 'cancelled' : alert.status,
  };
}

function publicSecurityReport(report) {
  const {
    deviceId, idempotencyKey, consentedAt, expiresAt, routeAgencyIds, ...visible
  } = report;
  return {
    ...copy(visible),
    accuracyMeters: report.accuracyMeters ?? null,
  };
}

export class InMemoryRepository {
  constructor() {
    this.agencies = new Map();
    this.routes = [];
    this.devices = new Map();
    this.deviceSetups = new Map();
    this.deviceNonces = new Map();
    this.agencyUsers = new Map();
    this.usersByName = new Map();
    this.platformUsers = new Map();
    this.platformUsersByName = new Map();
    this.reservedUsernames = new Set();
    this.alerts = new Map();
    this.idempotency = new Map();
    this.securityReports = new Map();
    this.securityReportIdempotency = new Map();
    this.alertContacts = new Map();
    this.alertLocations = new Map();
    this.outbox = new Map();
    this.dispatcherActions = new Map();
    this.mediaTokens = new Map();
    this.minimalAudits = new Map();
  }

  async registerDevice({ id, publicKey }) {
    if (!this.devices.has(id)) this.devices.set(id, { id, publicKey, revokedAt: null });
    return { id };
  }

  async getDevicePublicKey(id) {
    const device = this.devices.get(id);
    return device && !device.revokedAt ? device.publicKey : null;
  }

  async consumeDeviceNonce(deviceId, nonce, createdAt) {
    for (const [key, time] of this.deviceNonces) {
      if (time < createdAt - 5 * 60_000) this.deviceNonces.delete(key);
    }
    const key = `${deviceId}:${nonce}`;
    if (this.deviceNonces.has(key)) return false;
    this.deviceNonces.set(key, createdAt);
    return true;
  }

  async saveDeviceSetup({
    deviceId, cancelPinHash, duressPinHash, contacts, consentedAt, state, lga,
  }) {
    this.deviceSetups.set(deviceId, {
      consented_at: new Date(consentedAt),
      cancel_pin_hash: cancelPinHash,
      duress_pin_hash: duressPinHash,
      jurisdiction_state: state,
      jurisdiction_lga: lga,
      contacts: copy(contacts),
    });
  }

  async getDeviceSetup(deviceId) {
    return copy(this.deviceSetups.get(deviceId) || null);
  }

  async getDeviceContact(deviceId, contactId) {
    return this.deviceSetups.get(deviceId)?.contacts.find(({ id }) => id === contactId)?.phone || null;
  }

  async createAgency({
    id, name, state, lga = null, routes = [], roleTypes = {}, priority = 100,
  }) {
    this.agencies.set(id, {
      id,
      name,
      jurisdiction_state: state,
      jurisdiction_lga: lga,
      enabled: true,
    });
    this.routes = this.routes.filter((route) => route.agencyId !== id);
    const entries = Object.entries(roleTypes);
    if (!entries.length) {
      for (const type of routes) entries.push([type === 'security' ? 'police' : 'ambulance', [type]]);
    }
    for (const [role, types] of entries) {
      for (const type of types) {
        this.routes.push({
          agencyId: id,
          role,
          type,
          priority: typeof priority === 'object' ? priority[role] ?? 100 : priority,
        });
      }
    }
    return { id, name, state, lga };
  }

  async listAgencies() {
    return Array.from(this.agencies.values(), (agency) => ({
      id: agency.id,
      name: agency.name,
      state: agency.jurisdiction_state,
      lga: agency.jurisdiction_lga,
      enabled: agency.enabled,
    })).sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  }

  async getAgency(id) {
    const agency = this.agencies.get(id);
    return agency ? {
      id: agency.id,
      name: agency.name,
      state: agency.jurisdiction_state,
      lga: agency.jurisdiction_lga,
      enabled: agency.enabled,
    } : null;
  }

  async listAgencyUsers() {
    return Array.from(this.agencyUsers.values(), (user) => {
      const agency = this.agencies.get(user.agency_id);
      return agency ? {
        id: user.id,
        username: user.username,
        agencyId: user.agency_id,
        agencyName: agency.name,
        agencyEnabled: agency.enabled,
        role: user.role,
        enabled: user.enabled,
        createdAt: new Date(user.created_at),
      } : null;
    }).filter(Boolean).sort((left, right) => (
      left.agencyName.localeCompare(right.agencyName)
      || left.username.localeCompare(right.username)
      || left.id.localeCompare(right.id)
    ));
  }

  async createAgencyUser({ id, agencyId, username, passwordHash, totpSecret, role }) {
    if (this.reservedUsernames.has(username)) {
      throw Object.assign(new Error('username_unavailable'), { code: '23505' });
    }
    const user = {
      id,
      agency_id: agencyId,
      username,
      password_hash: passwordHash,
      totp_secret: totpSecret,
      totp_last_counter: -1,
      role,
      enabled: true,
      created_at: new Date(),
    };
    this.agencyUsers.set(id, user);
    this.usersByName.set(username, id);
    this.reservedUsernames.add(username);
  }

  async createPlatformUser({
    id, username, email = null, displayName = null, passwordHash, totpSecret,
  }) {
    if (this.reservedUsernames.has(username)) {
      throw Object.assign(new Error('username_unavailable'), { code: '23505' });
    }
    this.platformUsers.set(id, {
      id,
      username,
      email,
      display_name: displayName,
      password_hash: passwordHash,
      totp_secret: totpSecret,
      totp_last_counter: -1,
      enabled: true,
      created_at: new Date(),
    });
    this.platformUsersByName.set(username, id);
    this.reservedUsernames.add(username);
  }

  async getPlatformUser(username) {
    const user = this.platformUsers.get(this.platformUsersByName.get(username));
    return copy(user || null);
  }

  async consumePlatformTotpCounter(userId, counter) {
    const user = this.platformUsers.get(userId);
    if (!user || !user.enabled || user.totp_last_counter >= counter) return false;
    user.totp_last_counter = counter;
    return true;
  }

  async getAgencyUser(username) {
    const user = this.agencyUsers.get(this.usersByName.get(username));
    const agency = user && this.agencies.get(user.agency_id);
    if (!user || !agency) return null;
    return { ...copy(user), agency_enabled: agency.enabled };
  }

  async consumeTotpCounter(userId, counter) {
    const user = this.agencyUsers.get(userId);
    if (!user || !user.enabled || user.totp_last_counter >= counter) return false;
    user.totp_last_counter = counter;
    return true;
  }

  async findEligibleAgencies(type, state, lga) {
    return Array.from(this.routes
      .filter((route) => {
        const agency = this.agencies.get(route.agencyId);
        return agency?.enabled && route.type === type
          && agency.jurisdiction_state.toLowerCase() === state.toLowerCase()
          && (agency.jurisdiction_lga === null
            || agency.jurisdiction_lga.toLowerCase() === lga.toLowerCase());
      })
      .reduce((eligible, route) => {
        const existing = eligible.get(route.agencyId);
        if (!existing || route.priority < existing.priority
            || (route.priority === existing.priority && route.role < existing.role)) {
          const agency = this.agencies.get(route.agencyId);
          eligible.set(route.agencyId, {
            id: agency.id,
            name: agency.name,
            state: agency.jurisdiction_state,
            lga: agency.jurisdiction_lga,
            role: route.role,
            priority: route.priority,
          });
        }
        return eligible;
      }, new Map())
      .values())
      .sort((left, right) => left.priority - right.priority || left.id.localeCompare(right.id));
  }

  async findSecurityReportByIdempotency(deviceId, key, now) {
    const reportId = this.securityReportIdempotency.get(`${deviceId}:${key}`);
    const report = this.securityReports.get(reportId);
    return report && report.expiresAt.getTime() > now ? copy(report) : null;
  }

  async createSecurityReport(report, candidates, now) {
    const key = `${report.deviceId}:${report.idempotencyKey}`;
    const existingId = this.securityReportIdempotency.get(key);
    const existing = this.securityReports.get(existingId);
    if (existing && existing.expiresAt.getTime() > now) {
      return { report: copy(existing), created: false };
    }
    if (existing) this.securityReports.delete(existingId);
    const created = {
      ...copy(report),
      routeAgencyIds: candidates.map(({ id }) => id),
    };
    this.securityReports.set(created.id, created);
    this.securityReportIdempotency.set(key, created.id);
    return { report: copy(created), created: true };
  }

  async listSecurityReportsForAgency(agencyId, now) {
    return [...this.securityReports.values()]
      .filter((report) => report.expiresAt.getTime() > now
        && report.routeAgencyIds.includes(agencyId))
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, 100)
      .map(publicSecurityReport);
  }

  async findAlertByIdempotency(deviceId, key) {
    const alertId = this.idempotency.get(`${deviceId}:${key}`);
    return publicAlert(this.alerts.get(alertId));
  }

  async createAlert(alert, candidates, contacts, now, acceptBy) {
    const existingId = this.idempotency.get(`${alert.deviceId}:${alert.idempotencyKey}`);
    const existing = publicAlert(this.alerts.get(existingId));
    if (existing) return existing;
    const created = {
      ...copy(alert),
      status: 'active',
      agencyId: candidates[0]?.id || null,
      routeCandidates: copy(candidates),
      routeIndex: 0,
      acceptedAt: null,
      createdAt: new Date(now),
      acceptBy: new Date(acceptBy),
      escalated: false,
      duress: false,
      cancelledAt: null,
      supervisorFlaggedAt: null,
    };
    this.alerts.set(alert.id, created);
    this.idempotency.set(`${alert.deviceId}:${alert.idempotencyKey}`, alert.id);
    this.alertContacts.set(alert.id, copy(contacts));
    this.alertLocations.set(alert.id, [{ recordedAt: new Date(now), lat: alert.lat, lng: alert.lng }]);
    for (const contact of contacts) {
      this.#addOutbox({
        alertId: alert.id,
        deviceId: alert.deviceId,
        contactId: contact.id,
        kind: 'sms-alert',
        now,
      });
    }
    for (const candidate of candidates) {
      this.#addOutbox({
        alertId: alert.id,
        deviceId: alert.deviceId,
        agencyId: candidate.id,
        kind: 'alert-push',
        eventType: 'alert',
        now,
      });
    }
    return publicAlert(created);
  }

  async updateAlertLocation(alertId, deviceId, location, now) {
    const alert = this.alerts.get(alertId);
    if (!alert || alert.deviceId !== deviceId || alert.status !== 'active' || alert.cancelledAt) {
      return false;
    }
    alert.lat = location.lat;
    alert.lng = location.lng;
    alert.state = location.state;
    alert.lga = location.lga;
    this.alertLocations.get(alertId).push({
      recordedAt: new Date(now),
      lat: location.lat,
      lng: location.lng,
    });
    return true;
  }

  async listPendingOutbox({ alertId } = {}) {
    return [...this.outbox.values()]
      .filter((item) => item.delivered_at === null && (!alertId || item.alert_id === alertId))
      .map(copy);
  }

  async listReadyOutbox(now, limit = 100) {
    return [...this.outbox.values()]
      .filter((item) => item.delivered_at === null && item.next_attempt_at <= now)
      .sort((left, right) => left.created_at - right.created_at)
      .slice(0, limit)
      .map(copy);
  }

  async markOutboxDelivered(id, now) {
    const item = this.outbox.get(id);
    if (item) {
      item.delivered_at = new Date(now);
      item.last_error_code = null;
    }
  }

  async retryOutbox(id, attempts, nextAttemptAt, errorCode) {
    const item = this.outbox.get(id);
    if (!item) return;
    item.attempts = attempts + 1;
    item.next_attempt_at = new Date(nextAttemptAt);
    item.last_error_code = errorCode;
  }

  async publishOutbox(id) {
    this.outbox.delete(id);
  }

  async markAgencyPushDelivered(alertId, agencyId, eventType, now) {
    for (const item of this.outbox.values()) {
      if (item.alert_id === alertId && item.agency_id === agencyId
          && item.kind === 'alert-push' && item.event_type === eventType
          && item.delivered_at === null) {
        item.delivered_at = new Date(now);
      }
    }
  }

  async recordDispatcherAction(alertId, principal, action, now) {
    const alert = this.alerts.get(alertId);
    if (!alert || alert.status !== 'active' || !alert.acceptedAt
        || alert.agencyId !== principal.agencyId) return false;
    this.#addAction(alertId, principal, action, now);
    return true;
  }

  async recordDispatcherAttempt(alertId, principal, action, now) {
    this.#addAction(alertId, principal, action, now);
  }

  async deleteDeviceData(deviceId, now) {
    const alerts = [...this.alerts.values()].filter((alert) => alert.deviceId === deviceId);
    for (const alert of alerts) {
      this.#removeAlertContent(alert.id);
      this.alerts.delete(alert.id);
      this.minimalAudits.set(alert.id, {
        alertId: alert.id,
        type: alert.type,
        createdAt: copy(alert.createdAt),
        closedAt: new Date(now),
        agencyId: alert.agencyId,
        dispatcherId: null,
        outcome: 'device_deleted',
      });
    }
    for (const [id, report] of this.securityReports) {
      if (report.deviceId !== deviceId) continue;
      this.securityReports.delete(id);
      this.securityReportIdempotency.delete(`${deviceId}:${report.idempotencyKey}`);
    }
    this.devices.delete(deviceId);
    this.deviceSetups.delete(deviceId);
    return alerts.length;
  }

  async pruneExpiredData(cutoff, now) {
    for (const [id, token] of this.mediaTokens) {
      if (token.expiresAt <= now) this.mediaTokens.delete(id);
    }
    for (const [key, createdAt] of this.deviceNonces) {
      if (createdAt < cutoff) this.deviceNonces.delete(key);
    }
    let removedReports = 0;
    for (const [id, report] of this.securityReports) {
      if (report.expiresAt.getTime() > now) continue;
      this.securityReports.delete(id);
      this.securityReportIdempotency.delete(`${report.deviceId}:${report.idempotencyKey}`);
      removedReports++;
    }
    return removedReports;
  }

  async flagOverdueAlerts(cutoff, now) {
    const flagged = [];
    for (const alert of this.alerts.values()) {
      if (alert.status !== 'active' || alert.createdAt.getTime() > cutoff
          || alert.supervisorFlaggedAt) continue;
      alert.supervisorFlaggedAt = new Date(now);
      const agencyId = alert.agencyId || 'unassigned';
      this.#addAction(alert.id, {
        agencyId,
        userId: 'system',
        role: 'supervisor',
      }, 'supervisor-flagged', now);
      flagged.push({ id: alert.id, alert_id: alert.id, agency_id: alert.agencyId });
    }
    return copy(flagged);
  }

  async findActiveAlert(id) {
    const alert = this.alerts.get(id);
    return alert?.status === 'active' ? publicAlert(alert) : null;
  }

  async listAlertsForAgency(agencyId) {
    return [...this.alerts.values()]
      .filter((alert) => this.#visibleTo(alert, agencyId))
      .sort((left, right) => right.createdAt - left.createdAt)
      .map(publicAlert);
  }

  async getAlertForAgency(id, agencyId) {
    const alert = this.alerts.get(id);
    return this.#visibleTo(alert, agencyId) ? publicAlert(alert) : null;
  }

  async acceptAlert(id, principal, now) {
    const alert = this.alerts.get(id);
    const eligible = alert?.routeCandidates.some(({ id: agencyId }) => agencyId === principal.agencyId);
    if (!alert || alert.status !== 'active' || alert.acceptedAt || !eligible) {
      await this.recordDispatcherAttempt(id, principal, 'accept_denied', now);
      return false;
    }
    alert.agencyId = principal.agencyId;
    alert.acceptedAt = new Date(now);
    this.#addAction(id, principal, 'accepted', now);
    for (const candidate of alert.routeCandidates) {
      this.#addOutbox({
        alertId: id,
        deviceId: alert.deviceId,
        agencyId: candidate.id,
        kind: 'alert-push',
        eventType: candidate.id === principal.agencyId ? 'accepted' : 'accepted-elsewhere',
        now,
      });
    }
    return true;
  }

  async closeAlert(id, principal, outcome, now) {
    const alert = this.alerts.get(id);
    if (!alert || alert.status !== 'active' || !alert.acceptedAt
        || alert.agencyId !== principal.agencyId) {
      await this.recordDispatcherAttempt(id, principal, 'close_denied', now);
      return false;
    }
    this.#addAction(id, principal, 'closed', now);
    this.minimalAudits.set(id, {
      alertId: id,
      type: alert.type,
      createdAt: copy(alert.createdAt),
      closedAt: new Date(now),
      agencyId: principal.agencyId,
      dispatcherId: principal.userId,
      outcome,
    });
    this.#removeAlertContent(id);
    this.alerts.delete(id);
    for (const candidate of alert.routeCandidates) {
      this.#addOutbox({
        alertId: id,
        deviceId: alert.deviceId,
        agencyId: candidate.id,
        kind: 'alert-push',
        eventType: 'closed',
        now,
      });
    }
    return true;
  }

  async cancelAlert(id, deviceId, now) {
    const alert = this.alerts.get(id);
    if (!alert || alert.deviceId !== deviceId || alert.status !== 'active' || alert.cancelledAt) {
      return false;
    }
    alert.cancelledAt = new Date(now);
    this.#revokeMediaTokens(id);
    for (const item of this.outbox.values()) {
      if (item.alert_id === id && item.kind === 'sms-alert' && !item.delivered_at) {
        item.delivered_at = new Date(now);
      }
    }
    for (const contact of this.alertContacts.get(id) || []) {
      this.#addOutbox({
        alertId: id,
        deviceId,
        contactId: contact.id,
        kind: 'sms-cancel',
        now,
      });
    }
    for (const candidate of alert.routeCandidates) {
      this.#addOutbox({
        alertId: id,
        deviceId,
        agencyId: candidate.id,
        kind: 'alert-push',
        eventType: 'cancelled',
        now,
      });
    }
    return true;
  }

  async setDuress(id, deviceId, now) {
    const alert = this.alerts.get(id);
    if (!alert || alert.deviceId !== deviceId || alert.status !== 'active' || alert.cancelledAt) {
      return null;
    }
    alert.duress = true;
    this.#revokeMediaTokens(id);
    for (const candidate of alert.routeCandidates) {
      this.#addOutbox({
        alertId: id,
        deviceId,
        agencyId: candidate.id,
        kind: 'alert-push',
        eventType: 'alert-updated',
        now,
      });
    }
    return publicAlert(alert);
  }

  async listOverdueAlerts(now, limit = 100) {
    return [...this.alerts.values()]
      .filter((alert) => alert.status === 'active' && !alert.cancelledAt && !alert.acceptedAt
        && !alert.escalated && alert.acceptBy.getTime() <= now)
      .sort((left, right) => left.acceptBy - right.acceptBy)
      .slice(0, limit)
      .map(publicAlert);
  }

  async rerouteAlert(alertId, nextAgency, nextIndex, now, acceptBy) {
    const alert = this.alerts.get(alertId);
    if (!alert || alert.status !== 'active' || alert.cancelledAt || alert.acceptedAt) return false;
    alert.agencyId = nextAgency.id;
    alert.routeIndex = nextIndex;
    alert.escalated = true;
    alert.acceptBy = new Date(acceptBy);
    this.#addAction(alertId, {
      agencyId: nextAgency.id,
      userId: 'system',
      role: 'supervisor',
    }, 'escalated', now);
    this.#addOutbox({
      alertId,
      deviceId: alert.deviceId,
      agencyId: nextAgency.id,
      kind: 'alert-push',
      eventType: 'escalated',
      now,
    });
    return true;
  }

  async listAuditActions(alertId) {
    return copy(this.dispatcherActions.get(alertId) || []);
  }

  async listAuditActionsForAgency(alertId, agencyId) {
    const alert = this.alerts.get(alertId);
    const audit = this.minimalAudits.get(alertId);
    if (alert && !this.#visibleTo(alert, agencyId) && audit?.agencyId !== agencyId) return [];
    if (!alert && audit?.agencyId !== agencyId) return [];
    return (this.dispatcherActions.get(alertId) || [])
      .filter((entry) => entry.agencyId === agencyId)
      .map(copy);
  }

  async createMediaToken(token) {
    this.mediaTokens.set(token.id, copy({
      ...token,
      deviceResponse: token.deviceResponse || 'pending',
      deviceRespondedAt: token.deviceRespondedAt || null,
    }));
  }

  async listMediaTokens(alertId) {
    return [...this.mediaTokens.values()]
      .filter((token) => token.alertId === alertId)
      .map(({
        id, alertId: tokenAlertId, agencyId, tokenHash,
        deviceResponse, deviceRespondedAt,
      }) => ({
        id,
        alertId: tokenAlertId,
        agencyId,
        tokenHash,
        createdAt: this.mediaTokens.get(id).createdAt,
        expiresAt: this.mediaTokens.get(id).expiresAt,
        deviceResponse,
        deviceRespondedAt,
      }));
  }

  async updateMediaRequestResponse({ alertId, requestId, deviceId, response, now }) {
    const alert = this.alerts.get(alertId);
    const request = this.mediaTokens.get(requestId);
    if (!alert || alert.deviceId !== deviceId || alert.status !== 'active' || alert.cancelledAt
        || !request || request.alertId !== alertId) return false;
    if (response === 'stopped') {
      if (!['pending', 'accepted'].includes(request.deviceResponse)) return false;
    } else if (request.deviceResponse !== 'pending'
        || new Date(request.expiresAt).getTime() <= now) {
      return false;
    }
    request.deviceResponse = response;
    request.deviceRespondedAt = new Date(now);
    return true;
  }

  async stopMediaRequestForAgency({ alertId, requestId, agencyId, now }) {
    const alert = this.alerts.get(alertId);
    const request = this.mediaTokens.get(requestId);
    if (!alert || alert.status !== 'active' || alert.cancelledAt || !alert.acceptedAt
        || alert.agencyId !== agencyId || !request || request.alertId !== alertId
        || request.agencyId !== agencyId
        || !['pending', 'accepted'].includes(request.deviceResponse)) return false;
    request.deviceResponse = 'stopped';
    request.deviceRespondedAt = new Date(now);
    return true;
  }

  async listAlertLocations(alertId) {
    return copy(this.alertLocations.get(alertId) || []);
  }

  async listAlertContacts(alertId) {
    return copy(this.alertContacts.get(alertId) || []);
  }

  async findMinimalAudit(alertId) {
    return copy(this.minimalAudits.get(alertId) || null);
  }

  #visibleTo(alert, agencyId) {
    if (!alert || alert.status !== 'active') return false;
    if (alert.acceptedAt) return alert.agencyId === agencyId;
    return alert.routeCandidates.some(({ id }) => id === agencyId);
  }

  #addOutbox({ alertId = null, deviceId, contactId = null, agencyId = null, kind, eventType = null, now }) {
    const id = randomUUID();
    this.outbox.set(id, {
      id,
      alert_id: alertId,
      device_id: deviceId,
      contact_id: contactId,
      agency_id: agencyId,
      kind,
      event_type: eventType,
      attempts: 0,
      next_attempt_at: new Date(now),
      created_at: new Date(now),
      delivered_at: null,
      last_error_code: null,
    });
  }

  #addAction(alertId, principal, action, now) {
    const entries = this.dispatcherActions.get(alertId) || [];
    entries.push({
      alertId,
      agencyId: principal.agencyId,
      dispatcherId: principal.userId,
      dispatcherRole: principal.role,
      action,
      createdAt: new Date(now),
    });
    this.dispatcherActions.set(alertId, entries);
  }

  #removeAlertContent(alertId) {
    this.alertContacts.delete(alertId);
    this.alertLocations.delete(alertId);
    this.#revokeMediaTokens(alertId);
    for (const [id, item] of this.outbox) {
      if (item.alert_id === alertId) this.outbox.delete(id);
    }
  }

  #revokeMediaTokens(alertId) {
    for (const [id, token] of this.mediaTokens) {
      if (token.alertId === alertId) this.mediaTokens.delete(id);
    }
  }
}
