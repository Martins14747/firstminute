import { randomUUID } from 'node:crypto';

function mapAgency(row) {
  return row ? {
    id: row.id,
    name: row.name,
    state: row.jurisdiction_state,
    lga: row.jurisdiction_lga,
    role: row.agency_role,
    priority: row.priority,
  } : null;
}

function mapAlert(row) {
  if (!row) return null;
  return {
    id: row.id,
    deviceId: row.device_id,
    idempotencyKey: row.idempotency_key,
    type: row.alert_type,
    status: row.status,
    lat: row.lat,
    lng: row.lng,
    state: row.jurisdiction_state,
    lga: row.jurisdiction_lga,
    agencyId: row.agency_id,
    routeCandidates: row.route_candidates,
    routeIndex: row.route_index,
    acceptedAt: row.accepted_at,
    createdAt: row.created_at,
    acceptBy: row.accept_by,
    escalated: row.escalated,
    duress: row.duress,
    cancelledAt: row.cancelled_at,
    supervisorFlaggedAt: row.supervisor_flagged_at,
    status: row.cancelled_at ? 'cancelled' : row.status,
  };
}

function mapSecurityReport(row) {
  if (!row) return null;
  return {
    id: row.id,
    deviceId: row.device_id,
    idempotencyKey: row.idempotency_key,
    description: row.description,
    lat: row.lat,
    lng: row.lng,
    accuracyMeters: row.accuracy_meters == null ? null : Number(row.accuracy_meters),
    state: row.jurisdiction_state,
    lga: row.jurisdiction_lga,
    consentedAt: row.consented_at,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

export class PostgresRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async registerDevice({ id, publicKey }) {
    await this.pool.query(
      'INSERT INTO registered_devices (id, public_key) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
      [id, publicKey],
    );
    return { id };
  }

  async getDevicePublicKey(id) {
    const result = await this.pool.query(
      `SELECT public_key FROM registered_devices WHERE id = $1 AND revoked_at IS NULL`,
      [id],
    );
    return result.rows[0]?.public_key || null;
  }

  async consumeDeviceNonce(deviceId, nonce, createdAt) {
    await this.pool.query(`DELETE FROM device_nonces WHERE created_at < $1`, [
      new Date(createdAt - 5 * 60_000),
    ]);
    const result = await this.pool.query(
      `INSERT INTO device_nonces (device_id, nonce, created_at)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING nonce`,
      [deviceId, nonce, new Date(createdAt)],
    );
    return result.rowCount === 1;
  }

  async saveDeviceSetup({
    deviceId, cancelPinHash, duressPinHash, contacts, consentedAt, state, lga,
  }) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO device_setups
          (device_id, consented_at, cancel_pin_hash, duress_pin_hash, jurisdiction_state, jurisdiction_lga)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (device_id) DO UPDATE SET consented_at = EXCLUDED.consented_at,
           cancel_pin_hash = EXCLUDED.cancel_pin_hash,
           duress_pin_hash = EXCLUDED.duress_pin_hash,
           jurisdiction_state = EXCLUDED.jurisdiction_state,
           jurisdiction_lga = EXCLUDED.jurisdiction_lga, updated_at = now()`,
        [deviceId, new Date(consentedAt), cancelPinHash, duressPinHash, state, lga],
      );
      await client.query('DELETE FROM device_contacts WHERE device_id = $1', [deviceId]);
      for (const contact of contacts) {
        await client.query(
          `INSERT INTO device_contacts (id, device_id, name, phone) VALUES ($1, $2, $3, $4)`,
          [contact.id || randomUUID(), deviceId, contact.name, contact.phone],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getDeviceSetup(deviceId) {
    const setup = await this.pool.query(
      `SELECT consented_at, cancel_pin_hash, duress_pin_hash,
              jurisdiction_state, jurisdiction_lga
       FROM device_setups WHERE device_id = $1`,
      [deviceId],
    );
    if (!setup.rows[0]) return null;
    const contacts = await this.pool.query(
      `SELECT id, name, phone FROM device_contacts WHERE device_id = $1 ORDER BY created_at`,
      [deviceId],
    );
    return { ...setup.rows[0], contacts: contacts.rows };
  }

  async getDeviceContact(deviceId, contactId) {
    const result = await this.pool.query(
      `SELECT phone FROM device_contacts WHERE device_id = $1 AND id = $2`,
      [deviceId, contactId],
    );
    return result.rows[0]?.phone || null;
  }

  async createAgency({ id, name, state, lga = null, routes = [], roleTypes = {}, priority = 100 }) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO agencies (id, name, jurisdiction_state, jurisdiction_lga)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name,
           jurisdiction_state = EXCLUDED.jurisdiction_state,
           jurisdiction_lga = EXCLUDED.jurisdiction_lga`,
        [id, name, state, lga],
      );
      await client.query(`DELETE FROM agency_routes WHERE agency_id = $1`, [id]);
      const entries = Object.entries(roleTypes);
      if (!entries.length) {
        for (const alertType of routes) {
          entries.push([alertType === 'security' ? 'police' : 'ambulance', [alertType]]);
        }
      }
      for (const [role, alertTypes] of entries) {
        const rolePriority = typeof priority === 'object'
          ? priority[role] ?? 100
          : priority;
        for (const alertType of alertTypes) {
          await client.query(
            `INSERT INTO agency_routes (agency_id, agency_role, alert_type, priority)
             VALUES ($1, $2, $3, $4) ON CONFLICT (agency_id, agency_role, alert_type)
             DO UPDATE SET priority = EXCLUDED.priority`,
            [id, role, alertType, rolePriority],
          );
        }
      }
      await client.query('COMMIT');
      return { id, name, state, lga };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listAgencies() {
    const result = await this.pool.query(
      `SELECT id, name, jurisdiction_state AS state, jurisdiction_lga AS lga, enabled
       FROM agencies ORDER BY name, id`,
    );
    return result.rows;
  }

  async getAgency(id) {
    const result = await this.pool.query(
      `SELECT id, name, jurisdiction_state AS state, jurisdiction_lga AS lga, enabled
       FROM agencies WHERE id = $1`,
      [id],
    );
    return result.rows[0] || null;
  }

  async listAgencyUsers() {
    const result = await this.pool.query(
      `SELECT u.id, u.username, u.agency_id AS "agencyId", a.name AS "agencyName",
              a.enabled AS "agencyEnabled", u.role, u.enabled, u.created_at AS "createdAt"
       FROM agency_users u
       JOIN agencies a ON a.id = u.agency_id
       ORDER BY a.name, u.username, u.id`,
    );
    return result.rows;
  }

  async createAgencyUser({ id, agencyId, username, passwordHash, totpSecret, role }) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO auth_usernames (username) VALUES ($1)', [username]);
      await client.query(
        `INSERT INTO agency_users (id, agency_id, username, password_hash, totp_secret, role)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, agencyId, username, passwordHash, totpSecret, role],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async createPlatformUser({
    id, username, email = null, displayName = null, passwordHash, totpSecret,
  }) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO auth_usernames (username) VALUES ($1)', [username]);
      await client.query(
        `INSERT INTO platform_users (
           id, username, email, display_name, password_hash, totp_secret
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, username, email, displayName, passwordHash, totpSecret],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getPlatformUser(username) {
    const result = await this.pool.query(
      `SELECT id, username, email, display_name,
              password_hash, totp_secret, totp_last_counter, enabled
       FROM platform_users WHERE username = $1`,
      [username],
    );
    return result.rows[0] || null;
  }

  async consumePlatformTotpCounter(userId, counter) {
    const result = await this.pool.query(
      `UPDATE platform_users SET totp_last_counter = $2
       WHERE id = $1 AND enabled = true AND totp_last_counter < $2 RETURNING id`,
      [userId, counter],
    );
    return result.rowCount === 1;
  }

  async getAgencyUser(username) {
    const result = await this.pool.query(
      `SELECT u.id, u.agency_id, u.username, u.password_hash, u.totp_secret,
              u.totp_last_counter, u.role, u.enabled, a.enabled AS agency_enabled
       FROM agency_users u JOIN agencies a ON a.id = u.agency_id
       WHERE u.username = $1`,
      [username],
    );
    return result.rows[0] || null;
  }

  async consumeTotpCounter(userId, counter) {
    const result = await this.pool.query(
      `UPDATE agency_users SET totp_last_counter = $2
       WHERE id = $1 AND enabled = true AND totp_last_counter < $2 RETURNING id`,
      [userId, counter],
    );
    return result.rowCount === 1;
  }

  async findEligibleAgencies(type, state, lga) {
    const result = await this.pool.query(
      `SELECT a.id, a.name, a.jurisdiction_state, a.jurisdiction_lga,
              MIN(r.agency_role) AS agency_role, MIN(r.priority) AS priority
       FROM agencies a
       JOIN agency_routes r ON r.agency_id = a.id
       WHERE a.enabled = true AND r.alert_type = $1
         AND LOWER(a.jurisdiction_state) = LOWER($2)
         AND (a.jurisdiction_lga IS NULL OR LOWER(a.jurisdiction_lga) = LOWER($3))
       GROUP BY a.id, a.name, a.jurisdiction_state, a.jurisdiction_lga
       ORDER BY MIN(r.priority), a.id`,
      [type, state, lga],
    );
    return result.rows.map(mapAgency);
  }

  async findSecurityReportByIdempotency(deviceId, key, now) {
    const result = await this.pool.query(
      `SELECT * FROM security_reports
       WHERE device_id = $1 AND idempotency_key = $2 AND expires_at > $3`,
      [deviceId, key, new Date(now)],
    );
    return mapSecurityReport(result.rows[0]);
  }

  async createSecurityReport(report, _candidates, now) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `DELETE FROM security_reports
         WHERE device_id = $1 AND idempotency_key = $2 AND expires_at <= $3`,
        [report.deviceId, report.idempotencyKey, new Date(now)],
      );
      const inserted = await client.query(
        `INSERT INTO security_reports
          (id, device_id, idempotency_key, description, lat, lng, accuracy_meters,
           jurisdiction_state, jurisdiction_lga, consented_at, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (device_id, idempotency_key) DO NOTHING
         RETURNING *`,
        [
          report.id, report.deviceId, report.idempotencyKey, report.description,
          report.lat, report.lng, report.accuracyMeters, report.state, report.lga, report.consentedAt,
          report.createdAt, report.expiresAt,
        ],
      );
      let row = inserted.rows[0];
      if (!row) {
        const existing = await client.query(
          `SELECT * FROM security_reports WHERE device_id = $1 AND idempotency_key = $2`,
          [report.deviceId, report.idempotencyKey],
        );
        row = existing.rows[0];
      }
      if (!row) throw new Error('security report persistence failed');
      await client.query('COMMIT');
      return { report: mapSecurityReport(row), created: row.id === report.id };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listSecurityReportsForAgency(agencyId, now) {
    const result = await this.pool.query(
      `SELECT DISTINCT r.id, r.description, r.lat, r.lng, r.accuracy_meters,
              r.jurisdiction_state, r.jurisdiction_lga, r.created_at
       FROM security_reports r
       JOIN agency_routes route
         ON route.agency_id = $1 AND route.alert_type = 'security'
       JOIN agencies a ON a.id = route.agency_id
       WHERE a.enabled = true
         AND LOWER(a.jurisdiction_state) = LOWER(r.jurisdiction_state)
         AND (a.jurisdiction_lga IS NULL
           OR LOWER(a.jurisdiction_lga) = LOWER(r.jurisdiction_lga))
         AND r.expires_at > $2
       ORDER BY r.created_at DESC
       LIMIT 100`,
      [agencyId, new Date(now)],
    );
    return result.rows.map((row) => ({
      id: row.id,
      description: row.description,
      lat: row.lat,
      lng: row.lng,
      accuracyMeters: row.accuracy_meters == null ? null : Number(row.accuracy_meters),
      state: row.jurisdiction_state,
      lga: row.jurisdiction_lga,
      createdAt: row.created_at,
    }));
  }

  async findAlertByIdempotency(deviceId, key) {
    const result = await this.pool.query(
      `SELECT * FROM alerts WHERE device_id = $1 AND idempotency_key = $2`,
      [deviceId, key],
    );
    return mapAlert(result.rows[0]);
  }

  async createAlert(alert, candidates, contacts, now, acceptBy) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(
        `INSERT INTO alerts
          (id, device_id, idempotency_key, alert_type, status, lat, lng,
           jurisdiction_state, jurisdiction_lga, agency_id, route_candidates,
           route_index, created_at, accept_by)
         VALUES ($1, $2, $3, $4, 'active', $5, $6, $7, $8, $9, $10, 0, $11, $12)
         RETURNING *`,
        [
          alert.id, alert.deviceId, alert.idempotencyKey, alert.type,
          alert.lat, alert.lng, alert.state, alert.lga, candidates[0]?.id || null,
          JSON.stringify(candidates), new Date(now), new Date(acceptBy),
        ],
      );
      for (const contact of contacts) {
        await client.query(
          `INSERT INTO alert_contacts (alert_id, contact_id, name, phone)
           VALUES ($1, $2, $3, $4)`,
          [alert.id, contact.id, contact.name, contact.phone],
        );
        await this.insertOutbox(client, {
          alertId: alert.id,
          deviceId: alert.deviceId,
          contactId: contact.id,
          kind: 'sms-alert',
          now,
        });
      }
      for (let routeIndex = 0; routeIndex < candidates.length; routeIndex++) {
        const agency = candidates[routeIndex];
        await client.query(
          `INSERT INTO alert_routes (alert_id, agency_id, route_index, agency_role, priority)
           VALUES ($1, $2, $3, $4, $5)`,
          [alert.id, agency.id, routeIndex, agency.role, agency.priority],
        );
      }
      await client.query(
        `INSERT INTO alert_locations (alert_id, recorded_at, lat, lng)
         VALUES ($1, $2, $3, $4)`,
        [alert.id, new Date(now), alert.lat, alert.lng],
      );
      for (const agency of candidates) {
        await this.insertOutbox(client, {
          alertId: alert.id,
          deviceId: alert.deviceId,
          agencyId: agency.id,
          kind: 'alert-push',
          eventType: 'alert',
          now,
        });
      }
      await client.query('COMMIT');
      return mapAlert(result.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23505') {
        const existing = await this.findAlertByIdempotency(alert.deviceId, alert.idempotencyKey);
        if (existing) return existing;
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async updateAlertLocation(alertId, deviceId, location, now) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const updated = await client.query(
        `UPDATE alerts
         SET lat = $3, lng = $4, jurisdiction_state = $5, jurisdiction_lga = $6
         WHERE id = $1 AND device_id = $2 AND status = 'active' AND cancelled_at IS NULL
         RETURNING id`,
        [alertId, deviceId, location.lat, location.lng, location.state, location.lga],
      );
      if (!updated.rowCount) {
        await client.query('ROLLBACK');
        return false;
      }
      await client.query(
        `INSERT INTO alert_locations (alert_id, recorded_at, lat, lng)
         VALUES ($1, $2, $3, $4)`,
        [alertId, new Date(now), location.lat, location.lng],
      );
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async insertOutbox(
    client,
    { alertId = null, deviceId, contactId = null, agencyId = null, kind, eventType = null, now },
  ) {
    await client.query(
      `INSERT INTO delivery_outbox
        (id, alert_id, device_id, contact_id, agency_id, kind, event_type, next_attempt_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
      [randomUUID(), alertId, deviceId, contactId, agencyId, kind, eventType, new Date(now)],
    );
  }

  async listPendingOutbox({ alertId } = {}) {
    const result = await this.pool.query(
      `SELECT id, alert_id, device_id, contact_id, agency_id, kind, event_type, attempts, next_attempt_at
       FROM delivery_outbox
       WHERE delivered_at IS NULL AND ($1::text IS NULL OR alert_id = $1)
       ORDER BY created_at`,
      [alertId || null],
    );
    return result.rows;
  }

  async listReadyOutbox(now, limit = 100) {
    const result = await this.pool.query(
      `SELECT id, alert_id, device_id, contact_id, agency_id, kind, event_type, attempts
       FROM delivery_outbox
       WHERE delivered_at IS NULL AND next_attempt_at <= $1
       ORDER BY created_at LIMIT $2`,
      [new Date(now), limit],
    );
    return result.rows;
  }

  async markOutboxDelivered(id, now) {
    await this.pool.query(
      `UPDATE delivery_outbox SET delivered_at = $2, last_error_code = NULL WHERE id = $1`,
      [id, new Date(now)],
    );
  }

  async retryOutbox(id, attempts, nextAttemptAt, errorCode) {
    await this.pool.query(
      `UPDATE delivery_outbox SET attempts = $2, next_attempt_at = $3, last_error_code = $4
       WHERE id = $1`,
      [id, attempts + 1, new Date(nextAttemptAt), errorCode],
    );
  }

  async publishOutbox(id) {
    await this.pool.query(`DELETE FROM delivery_outbox WHERE id = $1`, [id]);
  }

  async markAgencyPushDelivered(alertId, agencyId, eventType, now) {
    await this.pool.query(
      `UPDATE delivery_outbox SET delivered_at = $4
       WHERE alert_id = $1 AND agency_id = $2 AND kind = 'alert-push'
         AND event_type = $3 AND delivered_at IS NULL`,
      [alertId, agencyId, eventType, new Date(now)],
    );
  }

  async recordDispatcherAction(alertId, principal, action, now) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const active = await client.query(
        `SELECT id FROM alerts WHERE id = $1 AND agency_id = $2
         AND status = 'active' AND accepted_at IS NOT NULL FOR UPDATE`,
        [alertId, principal.agencyId],
      );
      if (!active.rowCount) {
        await client.query('ROLLBACK');
        return false;
      }
      await this.insertDispatcherAction(client, alertId, principal, action, now);
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async recordDispatcherAttempt(alertId, principal, action, now) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.insertDispatcherAction(client, alertId, principal, action, now);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async deleteDeviceData(deviceId, now) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const alerts = await client.query(
        `SELECT id, alert_type, created_at, agency_id FROM alerts
         WHERE device_id = $1 FOR UPDATE`,
        [deviceId],
      );
      for (const alert of alerts.rows) {
        await client.query(`DELETE FROM delivery_outbox WHERE alert_id = $1`, [alert.id]);
        await client.query(`DELETE FROM alert_contacts WHERE alert_id = $1`, [alert.id]);
        await client.query(`DELETE FROM alert_locations WHERE alert_id = $1`, [alert.id]);
        await client.query(`DELETE FROM alerts WHERE id = $1`, [alert.id]);
        await client.query(
          `INSERT INTO alert_audit
            (alert_id, alert_type, created_at, closed_at, agency_id, dispatcher_id, outcome)
           VALUES ($1, $2, $3, $4, $5, NULL, 'device_deleted')
           ON CONFLICT (alert_id) DO NOTHING`,
          [alert.id, alert.alert_type, alert.created_at, new Date(now), alert.agency_id],
        );
      }
      await client.query(`DELETE FROM registered_devices WHERE id = $1`, [deviceId]);
      await client.query('COMMIT');
      return alerts.rowCount;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async pruneExpiredData(cutoff, now) {
    if (!Number.isFinite(cutoff) || !Number.isFinite(now)) {
      throw new TypeError('retention timestamps must be valid');
    }
    await this.pool.query(`DELETE FROM alert_media_tokens WHERE expires_at <= $1`, [new Date(now)]);
    await this.pool.query(
      `DELETE FROM device_nonces WHERE created_at < $1`,
      [new Date(now - 5 * 60_000)],
    );
    const reports = await this.pool.query(
      `DELETE FROM security_reports WHERE expires_at <= $1`,
      [new Date(now)],
    );
    return reports.rowCount;
  }

  async flagOverdueAlerts(cutoff, now) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(
        `UPDATE alerts SET supervisor_flagged_at = $2
         WHERE status = 'active' AND created_at <= $1 AND supervisor_flagged_at IS NULL
         RETURNING id, alert_type, agency_id`,
        [new Date(cutoff), new Date(now)],
      );
      for (const row of result.rows) {
        await this.insertDispatcherAction(client, row.id, {
          agencyId: row.agency_id || 'unassigned',
          userId: 'system',
          role: 'supervisor',
        }, 'supervisor-flagged', now);
      }
      await client.query('COMMIT');
      return result.rows;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async findActiveAlert(id) {
    const result = await this.pool.query(
      `SELECT * FROM alerts WHERE id = $1 AND status = 'active'`,
      [id],
    );
    return mapAlert(result.rows[0]);
  }

  async listAlertsForAgency(agencyId) {
    const result = await this.pool.query(
      `SELECT DISTINCT a.* FROM alerts a
       LEFT JOIN alert_routes r ON r.alert_id = a.id AND r.agency_id = $1
       WHERE a.status = 'active'
         AND ((a.accepted_at IS NULL AND (a.agency_id = $1 OR r.agency_id IS NOT NULL))
           OR (a.accepted_at IS NOT NULL AND a.agency_id = $1))
       ORDER BY a.created_at DESC`,
      [agencyId],
    );
    return result.rows.map(mapAlert);
  }

  async getAlertForAgency(id, agencyId) {
    const result = await this.pool.query(
      `SELECT DISTINCT a.* FROM alerts a
       LEFT JOIN alert_routes r ON r.alert_id = a.id AND r.agency_id = $2
       WHERE a.id = $1 AND a.status = 'active'
         AND ((a.accepted_at IS NULL AND (a.agency_id = $2 OR r.agency_id IS NOT NULL))
           OR (a.accepted_at IS NOT NULL AND a.agency_id = $2))`,
      [id, agencyId],
    );
    return mapAlert(result.rows[0]);
  }

  async acceptAlert(id, principal, now) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const updated = await client.query(
        `UPDATE alerts SET agency_id = $2, accepted_at = $3
         WHERE id = $1 AND status = 'active' AND accepted_at IS NULL
           AND (agency_id = $2 OR id IN (
             SELECT alert_id FROM alert_routes WHERE agency_id = $2
           ))
         RETURNING id`,
        [id, principal.agencyId, new Date(now)],
      );
      if (!updated.rowCount) {
        await client.query('COMMIT');
        await this.recordDispatcherAttempt(id, principal, 'accept_denied', now);
        return false;
      }
      await this.insertDispatcherAction(client, id, principal, 'accepted', now);
      const current = await client.query(
        `SELECT device_id, route_candidates FROM alerts WHERE id = $1`,
        [id],
      );
      for (const candidate of current.rows[0].route_candidates || []) {
        await this.insertOutbox(client, {
          alertId: id,
          deviceId: current.rows[0].device_id,
          agencyId: candidate.id,
          kind: 'alert-push',
          eventType: candidate.id === principal.agencyId ? 'accepted' : 'accepted-elsewhere',
          now,
        });
      }
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async closeAlert(id, principal, outcome, now) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const selected = await client.query(
        `SELECT * FROM alerts WHERE id = $1 AND agency_id = $2
         AND status = 'active' AND accepted_at IS NOT NULL FOR UPDATE`,
        [id, principal.agencyId],
      );
      const alert = selected.rows[0];
      if (!alert) {
        await client.query('COMMIT');
        await this.recordDispatcherAttempt(id, principal, 'close_denied', now);
        return false;
      }
      await this.insertDispatcherAction(client, id, principal, 'closed', now);
      await client.query(`DELETE FROM delivery_outbox WHERE alert_id = $1`, [id]);
      await client.query(`DELETE FROM alert_contacts WHERE alert_id = $1`, [id]);
      await client.query(`DELETE FROM alert_locations WHERE alert_id = $1`, [id]);
      await client.query(`DELETE FROM alerts WHERE id = $1`, [id]);
      await client.query(
        `INSERT INTO alert_audit
          (alert_id, alert_type, created_at, closed_at, agency_id, dispatcher_id, outcome)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, alert.alert_type, alert.created_at, new Date(now), principal.agencyId, principal.userId, outcome],
      );
      await this.insertOutbox(client, {
        alertId: id,
        deviceId: alert.device_id,
        agencyId: principal.agencyId,
        kind: 'alert-push',
        eventType: 'closed',
        now,
      });
      for (const candidate of alert.route_candidates || []) {
        if (candidate.id === principal.agencyId) continue;
        await this.insertOutbox(client, {
          alertId: id,
          deviceId: alert.device_id,
          agencyId: candidate.id,
          kind: 'alert-push',
          eventType: 'closed',
          now,
        });
      }
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async cancelAlert(id, deviceId, now) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const selected = await client.query(
        `SELECT * FROM alerts WHERE id = $1 AND device_id = $2 AND status = 'active' FOR UPDATE`,
        [id, deviceId],
      );
      const alert = selected.rows[0];
      if (!alert) {
        await client.query('ROLLBACK');
        return false;
      }
      const cancelled = await client.query(
        `UPDATE alerts SET cancelled_at = $2
         WHERE id = $1 AND status = 'active' AND cancelled_at IS NULL
         RETURNING id`,
        [id, new Date(now)],
      );
      if (!cancelled.rowCount) {
        await client.query('ROLLBACK');
        return false;
      }
      const contacts = await client.query(`SELECT contact_id FROM alert_contacts WHERE alert_id = $1`, [id]);
      await client.query(
        `UPDATE delivery_outbox SET delivered_at = $2
         WHERE alert_id = $1 AND kind = 'sms-alert' AND delivered_at IS NULL`,
        [id, new Date(now)],
      );
      for (const contact of contacts.rows) {
        await this.insertOutbox(client, {
          alertId: id,
          deviceId,
          contactId: contact.contact_id,
          kind: 'sms-cancel',
          now,
        });
      }
      for (const candidate of alert.route_candidates || []) {
        await this.insertOutbox(client, {
          alertId: id,
          deviceId,
          agencyId: candidate.id,
          kind: 'alert-push',
          eventType: 'cancelled',
          now,
        });
      }
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async setDuress(id, deviceId, now) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(
        `UPDATE alerts SET duress = true WHERE id = $1 AND device_id = $2
           AND status = 'active' AND cancelled_at IS NULL
         RETURNING id, agency_id, device_id, route_candidates`,
        [id, deviceId],
      );
      const alert = result.rows[0];
      if (!alert) {
        await client.query('ROLLBACK');
        return null;
      }
      for (const candidate of alert.route_candidates || []) {
        await this.insertOutbox(client, {
          alertId: id,
          deviceId,
          agencyId: candidate.id,
          kind: 'alert-push',
          eventType: 'alert-updated',
          now,
        });
      }
      await client.query('COMMIT');
      return alert;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listOverdueAlerts(now, limit = 100) {
    const result = await this.pool.query(
      `SELECT * FROM alerts WHERE status = 'active' AND cancelled_at IS NULL AND accepted_at IS NULL
       AND escalated = false AND accept_by <= $1 ORDER BY accept_by LIMIT $2`,
      [new Date(now), limit],
    );
    return result.rows.map(mapAlert);
  }

  async rerouteAlert(alertId, nextAgency, nextIndex, now, acceptBy) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(
        `UPDATE alerts SET agency_id = $2, route_index = $3, escalated = true, accept_by = $4
         WHERE id = $1 AND status = 'active' AND cancelled_at IS NULL
           AND accepted_at IS NULL RETURNING device_id`,
        [alertId, nextAgency.id, nextIndex, new Date(acceptBy)],
      );
      if (!result.rowCount) {
        await client.query('ROLLBACK');
        return false;
      }
      await this.insertOutbox(client, {
        alertId,
        deviceId: result.rows[0].device_id,
        agencyId: nextAgency.id,
        kind: 'alert-push',
        eventType: 'escalated',
        now,
      });
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listAuditActions(alertId) {
    const result = await this.pool.query(
      `SELECT alert_id AS "alertId", agency_id AS "agencyId", dispatcher_id AS "dispatcherId",
              dispatcher_role AS "dispatcherRole", action, created_at AS "createdAt"
       FROM dispatcher_actions WHERE alert_id = $1 ORDER BY created_at`,
      [alertId],
    );
    return result.rows;
  }

  async listAuditActionsForAgency(alertId, agencyId) {
    const result = await this.pool.query(
      `SELECT d.alert_id AS "alertId", d.agency_id AS "agencyId",
              d.dispatcher_id AS "dispatcherId", d.dispatcher_role AS "dispatcherRole",
              d.action, d.created_at AS "createdAt"
       FROM dispatcher_actions d
       LEFT JOIN alerts a ON a.id = d.alert_id AND a.status = 'active'
       LEFT JOIN alert_routes r ON r.alert_id = a.id AND r.agency_id = $2
       LEFT JOIN alert_audit aa ON aa.alert_id = d.alert_id AND aa.agency_id = $2
       WHERE d.alert_id = $1 AND d.agency_id = $2
         AND ((a.id IS NOT NULL AND (
               (a.accepted_at IS NOT NULL AND a.agency_id = $2) OR
               (a.accepted_at IS NULL AND (a.agency_id = $2 OR r.agency_id IS NOT NULL))
             )) OR aa.alert_id IS NOT NULL)
       ORDER BY d.created_at`,
      [alertId, agencyId],
    );
    return result.rows;
  }

  async createMediaToken({ id, alertId, agencyId, dispatcherId, tokenHash, expiresAt, createdAt }) {
    await this.pool.query(
      `INSERT INTO alert_media_tokens
        (id, alert_id, agency_id, dispatcher_id, token_hash, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, alertId, agencyId, dispatcherId, tokenHash, new Date(expiresAt), new Date(createdAt)],
    );
  }

  async listMediaTokens(alertId) {
    const result = await this.pool.query(
      `SELECT id, alert_id AS "alertId", agency_id AS "agencyId", token_hash AS "tokenHash",
              created_at AS "createdAt", expires_at AS "expiresAt",
              device_response AS "deviceResponse", device_responded_at AS "deviceRespondedAt"
       FROM alert_media_tokens WHERE alert_id = $1`,
      [alertId],
    );
    return result.rows;
  }

  async updateMediaRequestResponse({ alertId, requestId, deviceId, response, now }) {
    const result = await this.pool.query(
      `UPDATE alert_media_tokens
       SET device_response = $4, device_responded_at = $5
       WHERE id = $1 AND alert_id = $2
         AND EXISTS (
           SELECT 1 FROM alerts a
           WHERE a.id = $2 AND a.device_id = $3
             AND a.status = 'active' AND a.cancelled_at IS NULL
         )
         AND (
           ($4 = 'stopped' AND device_response IN ('pending', 'accepted')) OR
           ($4 IN ('accepted', 'declined') AND device_response = 'pending'
             AND expires_at > $5)
         )
       RETURNING id`,
      [requestId, alertId, deviceId, response, new Date(now)],
    );
    return result.rowCount === 1;
  }

  async stopMediaRequestForAgency({ alertId, requestId, agencyId, now }) {
    const result = await this.pool.query(
      `UPDATE alert_media_tokens
       SET device_response = 'stopped', device_responded_at = $4
       WHERE id = $1 AND alert_id = $2 AND agency_id = $3
         AND device_response IN ('pending', 'accepted')
         AND EXISTS (
           SELECT 1 FROM alerts a
           WHERE a.id = $2 AND a.agency_id = $3
             AND a.status = 'active' AND a.cancelled_at IS NULL
             AND a.accepted_at IS NOT NULL
         )
       RETURNING id`,
      [requestId, alertId, agencyId, new Date(now)],
    );
    return result.rowCount === 1;
  }

  async listAlertLocations(alertId) {
    const result = await this.pool.query(
      `SELECT recorded_at AS "recordedAt", lat, lng
       FROM alert_locations WHERE alert_id = $1 ORDER BY recorded_at`,
      [alertId],
    );
    return result.rows;
  }

  async listAlertContacts(alertId) {
    const result = await this.pool.query(
      `SELECT contact_id AS id, name, phone FROM alert_contacts WHERE alert_id = $1`,
      [alertId],
    );
    return result.rows;
  }

  async findMinimalAudit(alertId) {
    const result = await this.pool.query(
      `SELECT alert_id AS "alertId", alert_type AS type, created_at AS "createdAt",
              closed_at AS "closedAt", agency_id AS "agencyId",
              dispatcher_id AS "dispatcherId", outcome
       FROM alert_audit WHERE alert_id = $1`,
      [alertId],
    );
    return result.rows[0] || null;
  }

  async insertDispatcherAction(client, alertId, principal, action, now) {
    await client.query(
      `INSERT INTO dispatcher_actions
        (id, alert_id, agency_id, dispatcher_id, dispatcher_role, action, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [randomUUID(), alertId, principal.agencyId, principal.userId, principal.role, action, new Date(now)],
    );
  }
}
