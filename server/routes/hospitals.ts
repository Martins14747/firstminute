// routes/hospitals.js — Hospital finder.
//   GET /api/hospitals            list, optional ?state=&lat=&lng=&limit=
//   GET /api/hospitals/:id         one hospital
//   GET /api/hospitals/states      distinct states that have a hospital

import { sendJSON } from '../lib/http.ts';
import { listHospitals, getHospital, listStates } from '../data/hospitals.js';
import type { HttpRequest, HttpResponse, RouteParams, RouteQuery } from '../types/http.ts';

interface HospitalQuery {
  state?: string;
  lat?: number;
  lng?: number;
  limit?: number;
}

export function hospitalsListRoute(
  _req: HttpRequest,
  res: HttpResponse,
  _params: RouteParams,
  query: RouteQuery,
): void {
  const allowed = new Set(['state', 'lat', 'lng', 'limit']);
  if (Object.keys(query).some((key) => !allowed.has(key))) {
    return sendJSON(res, 400, { error: 'unsupported query parameter' });
  }
  if (query.state !== undefined && (typeof query.state !== 'string' || query.state.length > 80)) {
    return sendJSON(res, 400, { error: 'invalid state' });
  }
  const opts: HospitalQuery = {};
  if (typeof query.state === 'string' && query.state) opts.state = query.state;
  if ((query.lat === undefined) !== (query.lng === undefined)) {
    return sendJSON(res, 400, { error: 'latitude and longitude must be provided together' });
  }
  if (query.lat !== undefined) {
    if (typeof query.lat !== 'string' || typeof query.lng !== 'string'
        || !/^-?\d+(?:\.\d+)?$/.test(query.lat) || !/^-?\d+(?:\.\d+)?$/.test(query.lng)) {
      return sendJSON(res, 400, { error: 'invalid coordinates' });
    }
    const lat = Number(query.lat);
    const lng = Number(query.lng);
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return sendJSON(res, 400, { error: 'invalid coordinates' });
    }
    opts.lat = lat;
    opts.lng = lng;
  }
  if (query.limit !== undefined) {
    if (typeof query.limit !== 'string' || !/^\d+$/.test(query.limit)
        || Number(query.limit) < 1 || Number(query.limit) > 100) {
      return sendJSON(res, 400, { error: 'invalid limit' });
    }
    opts.limit = Number(query.limit);
  }
  const list = listHospitals(opts);
  sendJSON(res, 200, { count: list.length, hospitals: list });
}

export function hospitalStatesRoute(_req: HttpRequest, res: HttpResponse): void {
  sendJSON(res, 200, { states: listStates() });
}

export function hospitalDetailRoute(_req: HttpRequest, res: HttpResponse, params: RouteParams): void {
  const h = getHospital(params.id ?? '');
  if (!h) return sendJSON(res, 404, { error: 'unknown hospital' });
  sendJSON(res, 200, h);
}
