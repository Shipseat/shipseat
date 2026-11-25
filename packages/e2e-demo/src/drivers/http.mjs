// The http driver: one action, `request`, over fetch. Host allow-list, bearer token from an env var,
// per-context cookie jar, same-host redirects only.
//
// Driver interface (any driver has this shape):
//   { name, setup?(ctx), call(step, ctx) -> result, teardown?(ctx) }
// ctx = { runId, config, vars, secrets[], signal }. Push every secret value you hold onto ctx.secrets so
// failure output can scrub it. call() must honour ctx.signal (it aborts on a step or scene timeout).
import { hostAllowed } from '../config.mjs';

const MAX_REDIRECTS = 5;
const REDIRECT_STATUS = [301, 302, 303, 307, 308];

function storeCookies(res, jar, host, secrets) {
  const cookies = jar.get(host) ?? new Map();
  for (const line of res.headers.getSetCookie?.() ?? []) {
    const [pair, ...attrs] = line.split(';').map((s) => s.trim());
    const eq = pair.indexOf('=');
    if (eq < 1) continue;
    const name = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (attrs.some((a) => /^max-age=0$/i.test(a)) || !value) cookies.delete(name);
    else { cookies.set(name, value); secrets.push(value); }
  }
  jar.set(host, cookies);
}

async function readBody(res) {
  const text = await res.text();
  if (!/json/i.test(res.headers.get('content-type') ?? '')) return text;
  try { return JSON.parse(text); } catch { return text; }
}

/**
 * Create the http driver.
 * @param {object} config resolved config (baseUrl, allowedHosts, tokenEnv)
 * @param {{env?: object, fetchImpl?: Function}} [options]
 */
export function createHttpDriver(config, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const base = new URL(config.baseUrl);

  const assertAllowed = (url) => {
    if (!hostAllowed(url, config.allowedHosts)) throw new Error(`host ${url.host} is not in allowedHosts; refusing to send ${url.origin}${url.pathname}`);
  };

  return {
    name: 'http',

    setup(ctx) {
      ctx.jar = new Map();
      if (config.tokenEnv) {
        const token = env[config.tokenEnv];
        if (!token) throw new Error(`environment variable ${config.tokenEnv} (config tokenEnv) is not set`);
        ctx.token = token;
        ctx.secrets.push(token);
      }
    },

    /** step.action = { name: 'request', args: { method, path, query, headers, body, auth, redirect } } */
    async call(step, ctx) {
      const { name, args = {} } = step.action;
      if (name !== 'request') throw new Error(`http driver has no action ${name}; use request`);
      if (typeof args.path !== 'string' || !args.path) throw new Error('request needs args.path');
      let url = new URL(args.path, base);
      for (const [k, v] of Object.entries(args.query ?? {})) url.searchParams.set(k, String(v));
      let method = String(args.method ?? 'GET').toUpperCase();
      const headers = Object.fromEntries(Object.entries(args.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
      let body;
      if (args.body !== undefined) {
        body = typeof args.body === 'string' ? args.body : JSON.stringify(args.body);
        if (typeof args.body !== 'string' && !headers['content-type']) headers['content-type'] = 'application/json';
      }

      for (let hop = 0; ; hop += 1) {
        assertAllowed(url);
        const sent = { ...headers };
        if (ctx.token && args.auth !== false && url.origin === base.origin && !sent.authorization) sent.authorization = `Bearer ${ctx.token}`;
        const cookies = ctx.jar.get(url.host);
        if (cookies?.size && !sent.cookie) sent.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');

        let res;
        try {
          res = await fetchImpl(url, { method, headers: sent, body, redirect: 'manual', signal: ctx.signal });
        } catch (err) {
          if (err?.name === 'AbortError' || err?.name === 'TimeoutError') throw err;
          throw new Error(`${method} ${url.origin}${url.pathname} failed: ${err.cause?.code ?? err.message}`);
        }
        storeCookies(res, ctx.jar, url.host, ctx.secrets);

        const location = res.headers.get('location');
        if (REDIRECT_STATUS.includes(res.status) && location && args.redirect !== 'manual') {
          await res.arrayBuffer();
          const next = new URL(location, url);
          if (next.host !== url.host) throw new Error(`redirect from ${url.host} to ${next.host} refused (redirects must stay on the same host; use redirect "manual" to assert on it)`);
          if (hop >= MAX_REDIRECTS) throw new Error(`more than ${MAX_REDIRECTS} redirects from ${base.origin}${args.path}`);
          if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) { method = 'GET'; body = undefined; delete headers['content-type']; }
          url = next;
          continue;
        }
        return { status: res.status, headers: Object.fromEntries(res.headers), body: await readBody(res), url: url.href };
      }
    },
  };
}
