// lib/router.js — Minimal method+pattern router.
// Routes are registered as { method, pattern, handler }. A handler is
// async (req, res, params) => void. Patterns may contain :params.

import type { HttpRequest, HttpResponse, RouteParams, RouteQuery } from '../types/http.ts';

type RouteHandler = (
  req: HttpRequest,
  res: HttpResponse,
  params: RouteParams,
  query: RouteQuery,
  pathname: string,
) => void | Promise<void>;

interface Route {
  method: string;
  pattern: string;
  handler: RouteHandler;
}

export class Router {
  private readonly routes: Route[] = [];

  add(method: string, pattern: string, handler: RouteHandler): this {
    this.routes.push({ method: method.toUpperCase(), pattern, handler });
    return this;
  }
  get(p: string, h: RouteHandler): this { return this.add('GET', p, h); }
  post(p: string, h: RouteHandler): this { return this.add('POST', p, h); }
  put(p: string, h: RouteHandler): this { return this.add('PUT', p, h); }
  del(p: string, h: RouteHandler): this { return this.add('DELETE', p, h); }
  options(p: string, h: RouteHandler): this { return this.add('OPTIONS', p, h); }

  /** Convert a pattern like /api/incidents/:id into a regex + param names.
   *  A trailing /* is a catch-all wildcard that matches the rest of the path. */
  static compile(pattern: string): { re: RegExp; params: string[]; isWildcard: boolean } {
    const params: string[] = [];
    let isWildcard = false;
    let body = pattern;
    // Catch-all: trailing /*
    if (body.endsWith('/*')) {
      isWildcard = true;
      body = body.slice(0, -2); // strip /*
    }
    const escaped = body.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/:([A-Za-z_]\w*)/g, (_match, name: string) => {
        params.push(name);
        return '([A-Za-z0-9_-]+)';
      });
    const suffix = isWildcard ? '.*' : '';
    const re = new RegExp('^' + escaped + suffix + '$');
    return { re, params, isWildcard };
  }

  /** Find a matching route. Returns { route, params } or null. */
  match(method: string, pathname: string): { route: Route; params: RouteParams } | null {
    for (const route of this.routes) {
      if (route.method !== method.toUpperCase()) continue;
      const { re, params } = Router.compile(route.pattern);
      const match = re.exec(pathname);
      if (match) {
        const out: RouteParams = {};
        params.forEach((p, i) => {
          const value = match[i + 1];
          if (value !== undefined) out[p] = value;
        });
        return { route, params: out };
      }
    }
    return null;
  }

  /** Dispatch a request. Handles OPTIONS, 404, 405, and 500.
   */
  async dispatch(
    req: HttpRequest,
    res: HttpResponse,
    pathname: string,
    query: RouteQuery = {},
  ): Promise<void> {
    if (req.method === 'OPTIONS') {
      const headers: Record<string, string> = {
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Range',
      };
      if (res.corsOrigin) {
        headers['Access-Control-Allow-Origin'] = res.corsOrigin;
        headers.Vary = 'Origin';
      }
      res.writeHead(204, headers);
      res.end();
      return;
    }
    const match = this.match(req.method || '', pathname);
    if (!match) {
      // If path matches but method differs → 405
      const anyMethod = this.routes.some(r => Router.compile(r.pattern).re.test(pathname));
      if (anyMethod) return sendMethodNotAllowed(res);
      return sendNotFound(res);
    }
    try {
      await match.route.handler(req, res, match.params, query, pathname);
    } catch {
      console.error('[router] handler error');
      if (!res.headersSent) {
        sendJSON(res, 500, { error: 'internal server error' });
      }
    }
  }
}

import { sendJSON } from './http.ts';
function sendNotFound(res: HttpResponse): void {
  sendJSON(res, 404, { error: 'not found' });
}
function sendMethodNotAllowed(res: HttpResponse): void {
  sendJSON(res, 405, { error: 'method not allowed' });
}
