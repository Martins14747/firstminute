import createClient from 'openapi-fetch';
import type { paths } from './generated.js';

export function createAlertApiClient(baseUrl: string, headers?: HeadersInit) {
  return createClient<paths>({ baseUrl, headers });
}
