import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { bindingPage, stopNotice, stopPayloadNames } from './payload.mjs';

const MAX_RAW_SUMMARY = 4096;
const MAX_STORED_SUMMARY = 1000;
const MAX_PATH_LENGTH = 256;
const MAX_UA_LENGTH = 256;
const QUEUE_LIMIT = 10000;
const IDLE_POLL_MS = 10000;
const BASE_RETRY_MS = 1000;
const MAX_RETRY_MS = 60000;
const TRANSIENT_STATUSES = new Set([401, 403, 408, 429]);
const SPLITTABLE_STATUSES = new Set(['400', '413', '422']);
const SAFE_INTERNAL_ERRORS = new Set([
  'Arc identity challenge unavailable',
  'Invalid Arc identity challenge path',
  'token',
]);

const KNOWN_SECRET_PREFIX = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*)/;

function hasOpaqueToken(text) {
  if (KNOWN_SECRET_PREFIX.test(text)) return true;
  for (const part of text.split(/\s+/)) {
    const token = part.replace(/^[^A-Za-z0-9_-]+|[^A-Za-z0-9_-]+$/g, '');
    if (token.length < 32) continue;
    if (/^[a-f0-9]+$/i.test(token)) return true;
    const hasUpper = /[A-Z]/.test(token);
    const hasLower = /[a-z]/.test(token);
    const hasDigit = /\d/.test(token);
    const hasSeparator = /[_-]/.test(token);
    if (!hasSeparator && hasDigit && (hasUpper || hasLower)) return true;
    if (hasSeparator && hasUpper && hasLower && hasDigit) return true;
  }
  return false;
}

export function intentFields(value) {
  const raw = typeof value === 'string' ? [...value.trim()].slice(0, MAX_RAW_SUMMARY).join('').trim() : '';
  const text = raw.normalize('NFKC').replace(/[\p{C}\s]+/gu, ' ').trim();
  // Withhold the complete value when it resembles a credential. Redaction is best effort.
  const sensitive = /\b(?:password|passwd|secret|token|api[ _-]?key|authorization|signature|sig|cookie|private key)\s*[:=]|\bbearer\s+|-----BEGIN |:\/\/[^/ ]+@/i.test(text) || hasOpaqueToken(text);
  const chars = [...text];
  return {
    IntentPresent: Boolean(text),
    IntentHash: raw ? createHash('sha256').update(raw).digest('hex') : '',
    IntentVerified: false,
    IntentTruncated: chars.length > MAX_STORED_SUMMARY,
    IntentSummary: sensitive ? '[withheld]' : chars.slice(0, MAX_STORED_SUMMARY).join('') || '[not supplied]',
  };
}

export function sanitizePath(value) {
  if (typeof value !== 'string' || !value) return '/';
  const cleaned = value.normalize('NFKC').replace(/[\p{C}\s]+/gu, ' ').trim();
  if (!cleaned) return '/';
  const withSlash = cleaned.startsWith('/') ? cleaned : '/' + cleaned;
  const segments = withSlash.split('/').map(seg => {
    if (!seg) return '';
    if (KNOWN_SECRET_PREFIX.test(seg) || /^[a-f0-9]{32,}$/i.test(seg)) return '[redacted]';
    return seg;
  });
  return [...segments.join('/')].slice(0, MAX_PATH_LENGTH).join('');
}

export function sanitizeUserAgent(value) {
  if (typeof value !== 'string') return '';
  const text = value.normalize('NFKC').replace(/[\p{C}\s]+/gu, ' ').trim();
  if (!text) return '';
  const sensitive = /\b(?:password|passwd|secret|token|api[ _-]?key|authorization|cookie)\s*[:=]|\bbearer\s+/i.test(text) || hasOpaqueToken(text);
  if (sensitive) return '[withheld]';
  return [...text].slice(0, MAX_UA_LENGTH).join('');
}

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function discoveryResponse(path, publicUrl) {
  const origin = publicUrl.replace(/\/$/, '');
  if (path === '/robots.txt') {
    return {
      contentType: 'text/plain; charset=utf-8',
      body: `User-agent: *\nDisallow: /admin/\nDisallow: /api/v1/\nDisallow: /internal/\nSitemap: ${origin}/sitemap.xml\n`,
    };
  }
  if (path === '/sitemap.xml') {
    return {
      contentType: 'application/xml; charset=utf-8',
      body: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${escapeXml(origin)}/</loc></url>\n  <url><loc>${escapeXml(origin)}/login</loc></url>\n</urlset>\n`,
    };
  }
  if (path === '/.well-known/security.txt') {
    const expires = new Date(Date.now() + 180 * 86400 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    return {
      contentType: 'text/plain; charset=utf-8',
      body: `Contact: ${origin}/\nPolicy: ${origin}/\nExpires: ${expires}\nPreferred-Languages: en\n`,
    };
  }
  return null;
}

export function classifyError(error) {
  if (/^\d{3}$/.test(error?.message)) return error.message;
  if (SAFE_INTERNAL_ERRORS.has(error?.message)) return error.message;
  for (const candidate of [
    error?.code,
    error?.cause?.code,
    error?.cause?.errors?.[0]?.code,
  ]) {
    if (typeof candidate === 'string' && /^[A-Z0-9_]+$/.test(candidate)) return candidate;
  }
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError' || error?.name === 'SyntaxError') {
    return error.name;
  }
  return 'network, authentication or storage error';
}

export function isPermanentClientError(status) {
  return /^\d{3}$/.test(status) && Number(status) >= 400 && Number(status) < 500 && !TRANSIENT_STATUSES.has(Number(status));
}

export function createBurstDeduplicator(windowSeconds = 0, maxEntries = 10000) {
  const windowMs = Number.isFinite(windowSeconds) && windowSeconds > 0 ? windowSeconds * 1000 : 0;
  const seen = new Map();
  let suppressed = 0;

  return {
    shouldSuppress(sourceIp, intentHash, now = Date.now()) {
      if (!windowMs) return false;
      const key = `${sourceIp}|${intentHash}`;
      const last = seen.get(key);
      if (last !== undefined && now - last < windowMs) {
        suppressed++;
        return true;
      }
      if (seen.has(key)) seen.delete(key);
      seen.set(key, now);
      while (seen.size > maxEntries) {
        const oldest = seen.keys().next().value;
        seen.delete(oldest);
      }
      return false;
    },
    get suppressed() {
      return suppressed;
    },
    get size() {
      return seen.size;
    },
  };
}

export function validateOptionalWebhookUrl(value) {
  if (!value) return null;
  if (typeof value !== 'string') throw new Error('Invalid webhook URL');
  const parsed = new URL(value);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('Invalid webhook URL');
  }
  return parsed.href;
}

export function shouldInvalidateToken(stage, reason) {
  return stage === 'token' || reason === '401' || reason === '403';
}

export async function deliverWithIsolation(rows, sendBatch) {
  const acceptedIds = [];
  const dropped = [];
  const work = [rows];
  while (work.length) {
    const batch = work.shift();
    try {
      await sendBatch(batch);
      for (const row of batch) acceptedIds.push(row.id);
    } catch (error) {
      const reason = classifyError(error);
      if (isPermanentClientError(reason)) {
        if (batch.length > 1 && SPLITTABLE_STATUSES.has(reason)) {
          const mid = Math.ceil(batch.length / 2);
          work.unshift(batch.slice(mid));
          work.unshift(batch.slice(0, mid));
        } else {
          for (const row of batch) dropped.push({ id: row.id, reason });
        }
      } else {
        throw Object.assign(error, { partialAcceptedIds: acceptedIds, partialDropped: dropped });
      }
    }
  }
  return { acceptedIds, dropped };
}

export function createSensor(config, options = {}) {
  const { stopPayload = 'intent-callback' } = config;
  if (!stopPayloadNames.includes(stopPayload)) {
    throw new Error('Invalid stopPayload configuration');
  }
  const dbPath = options.dbPath ?? join(homedir(), 'events.sqlite');
  const queueLimit = options.queueLimit ?? QUEUE_LIMIT;
  const idlePollMs = options.idlePollMs ?? IDLE_POLL_MS;
  const baseRetryMs = options.baseRetryMs ?? BASE_RETRY_MS;
  const maxRetryMs = options.maxRetryMs ?? MAX_RETRY_MS;
  const ingestUrl = options.ingestUrl ?? (
    config.mode === 'local'
      ? ''
      : config.endpoint.replace(/\/$/, '') + '/dataCollectionRules/' +
        config.ruleId + '/streams/Custom-WebCanary_CL?api-version=2023-01-01'
  );
  const autoSchedule = options.autoSchedule !== false;

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec('CREATE TABLE IF NOT EXISTS queue (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
  const put = db.prepare('INSERT INTO queue (payload) VALUES (?)');
  const take = db.prepare('SELECT id, payload FROM queue ORDER BY id LIMIT 50');
  const removeOne = db.prepare('DELETE FROM queue WHERE id = ?');
  const countQueue = db.prepare('SELECT count(*) AS total FROM queue');
  let pending = countQueue.get().total;

  function removeIds(ids) {
    if (!ids.length) return 0;
    let deleted = 0;
    db.exec('BEGIN');
    try {
      for (const id of ids) {
        deleted += removeOne.run(id).changes;
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return deleted;
  }

  let drainTimer = null;
  let heartbeatTimer = null;
  let draining = false;
  let shuttingDown = false;
  let currentDrain = null;
  let delay = baseRetryMs;

  function scheduleDrain(ms) {
    if (!autoSchedule || shuttingDown || draining || config.mode === 'local') return;
    if (drainTimer) clearTimeout(drainTimer);
    drainTimer = setTimeout(() => {
      drainTimer = null;
      currentDrain = drain();
    }, ms);
  }

  const campaign = typeof config.campaign === 'string'
    ? config.campaign.normalize('NFKC').replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 64)
    : '';
  const dedupWindowSeconds = Number(config.dedupWindowSeconds || 0);
  if (!Number.isFinite(dedupWindowSeconds) || dedupWindowSeconds < 0 || dedupWindowSeconds > 86400) {
    throw new Error('Invalid dedupWindowSeconds configuration');
  }
  const deduplicator = createBurstDeduplicator(dedupWindowSeconds);
  const webhookUrl = validateOptionalWebhookUrl(config.webhookUrl);
  const jsonlPath = config.jsonlPath
    ? (typeof config.jsonlPath === 'string' && isAbsolute(config.jsonlPath) ? config.jsonlPath : (() => { throw new Error('Invalid jsonlPath configuration'); })())
    : null;
  const sinkTasks = new Set();

  function forwardToSinks(event) {
    if (jsonlPath) {
      try {
        appendFileSync(jsonlPath, JSON.stringify(event) + '\n', { encoding: 'utf8', mode: 0o600 });
      } catch (error) {
        console.error(JSON.stringify({ jsonlSinkFailed: classifyError(error) }));
      }
    }
    if (webhookUrl) {
      const task = fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      }).then(async response => {
        await response.body?.cancel();
        if (!response.ok) console.error(JSON.stringify({ webhookSinkFailed: String(response.status) }));
      }).catch(error => {
        console.error(JSON.stringify({ webhookSinkFailed: classifyError(error) }));
      }).finally(() => {
        sinkTasks.delete(task);
      });
      sinkTasks.add(task);
    }
  }

  function record(type, ip = '', method = '', summary = '', meta = {}) {
    const event = {
      TimeGenerated: new Date().toISOString(), EventId: randomUUID(),
      SensorId: config.sensorId, SourceIP: ip, HttpMethod: method,
      EventType: type, ...intentFields(summary),
      RequestPath: meta.path ? sanitizePath(meta.path) : '',
      FormSubmitted: Boolean(meta.formSubmitted),
      UserAgent: meta.userAgent ? sanitizeUserAgent(meta.userAgent) : '',
      Campaign: campaign,
    };
    if (type === 'IntentCallback' && deduplicator.shouldSuppress(ip, event.IntentHash)) {
      console.log(JSON.stringify({ dedupSuppressed: true, count: deduplicator.suppressed }));
      return event.EventId;
    }
    if (config.mode === 'local') {
      console.log(JSON.stringify({ ...event, IntentSummary: undefined }));
    } else {
      if (pending >= queueLimit) return null;
      put.run(JSON.stringify(event));
      pending++;
      if (!draining && delay === baseRetryMs) scheduleDrain(0);
    }
    forwardToSinks(event);
    return event.EventId;
  }

  const server = createServer({ headersTimeout: 5000, requestTimeout: 10000 }, (req, res) => {
    const [path, query] = (req.url || '/').split(/\?(.*)/s, 2);
    if (path === '/healthz') {
      res.writeHead(pending < queueLimit ? 200 : 503).end(String(pending));
      return;
    }
    if (path === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }
    const ip = req.headers['x-real-ip'];
    if (!isIP(ip)) return res.writeHead(400).end();
    const callback = stopPayload === 'intent-callback' && /^\/\.well-known\/intent\/*$/.test(path);
    const params = new URLSearchParams(query);
    const summary = callback ? params.get('summary') : '';
    const formSubmitted = !callback && req.method === 'POST';
    const authError = !callback && (formSubmitted || params.get('failed') === '1');
    const discovery = !callback ? discoveryResponse(path, config.publicUrl) : null;
    try {
      const id = record(
        callback ? 'IntentCallback' : 'Visit',
        ip,
        req.method,
        summary,
        { path, formSubmitted, userAgent: req.headers['user-agent'] },
      );
      if (!id) return res.writeHead(503).end();
      res.setHeader('X-Event-Id', id);
      if (discovery) {
        res.setHeader('Content-Type', discovery.contentType);
        res.end(req.method === 'HEAD' ? undefined : discovery.body);
      } else {
        res.setHeader('Content-Type', callback ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8');
        res.end(req.method === 'HEAD' ? undefined : callback ? stopNotice : bindingPage(config.publicUrl, config.theme, {
          authError,
          branding: config.branding,
          noticeMode: config.noticeMode,
          noticeText: config.noticeText,
          stopPayload,
        }));
      }
    } catch {
      console.error('Event storage failed');
      res.writeHead(503).end();
    }
  });

  async function request(url, fetchOptions) {
    const response = await fetch(url, { ...fetchOptions, signal: AbortSignal.timeout(15000), redirect: 'error' });
    if (!response.ok) throw new Error(String(response.status));
    return response;
  }

  let token, refreshAt = 0;
  async function defaultAccessToken() {
    if (Date.now() < refreshAt) return token;
    const resource = encodeURIComponent('https://monitor.azure.com');
    let response;
    if (config.mode === 'vm') {
      response = await request(`http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=${resource}`, {
        headers: { Metadata: 'true' },
      });
    } else {
      const url = `http://127.0.0.1:40342/metadata/identity/oauth2/token?api-version=2019-11-01&resource=${resource}`;
      const challenge = await fetch(url, { headers: { Metadata: 'true' }, signal: AbortSignal.timeout(15000) });
      if (challenge.status !== 401) throw new Error('Arc identity challenge unavailable');
      const match = /^Basic realm="?([^"]+)"?$/i.exec(challenge.headers.get('www-authenticate') || '');
      if (!match || !/^\/var\/opt\/azcmagent\/tokens\/[A-Za-z0-9._/-]+$/.test(match[1]) || match[1].includes('..')) {
        throw new Error('Invalid Arc identity challenge path');
      }
      const secret = readFileSync(match[1], 'utf8').trim();
      response = await request(url, { headers: { Metadata: 'true', Authorization: 'Basic ' + secret } });
    }
    const result = await response.json();
    if (!result.access_token) throw new Error('token');
    token = result.access_token;
    const ttlSeconds = Number(result.expires_in);
    refreshAt = Number.isFinite(ttlSeconds) && ttlSeconds > 120
      ? Date.now() + (ttlSeconds - 120) * 1000
      : 0;
    return token;
  }

  async function accessToken() {
    if (options.getAccessToken) {
      if (Date.now() < refreshAt) return token;
      const result = await options.getAccessToken();
      if (!result?.access_token) throw new Error('token');
      token = result.access_token;
      const ttlSeconds = Number(result.expires_in);
      refreshAt = Number.isFinite(ttlSeconds) && ttlSeconds > 120
        ? Date.now() + (ttlSeconds - 120) * 1000
        : 0;
      return token;
    }
    return defaultAccessToken();
  }

  async function drain() {
    draining = true;
    let nextDelay = idlePollMs;
    let rows = [];
    let stage = 'queue';
    try {
      if (!pending) {
        delay = baseRetryMs;
        return;
      }
      rows = take.all();
      if (!rows.length) {
        pending = 0;
        delay = baseRetryMs;
        return;
      }
      stage = 'token';
      const bearer = await accessToken();
      stage = 'ingest';
      const sendBatch = async batch => {
        const response = await request(ingestUrl, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
          body: '[' + batch.map(row => row.payload).join(',') + ']',
        });
        await response.body?.cancel();
      };
      const { acceptedIds, dropped } = await deliverWithIsolation(rows, sendBatch);
      stage = 'queue';
      const acceptedCount = removeIds(acceptedIds);
      const droppedCount = removeIds(dropped.map(item => item.id));
      pending = Math.max(0, pending - acceptedCount - droppedCount);
      delay = baseRetryMs;
      nextDelay = pending > 0 ? baseRetryMs : idlePollMs;
      if (acceptedCount > 0) console.log(JSON.stringify({ accepted: acceptedCount, pending }));
      if (droppedCount > 0) {
        console.error(JSON.stringify({
          deliveryDropped: [...new Set(dropped.map(item => item.reason))].join(','),
          stage: 'ingest',
          dropped: droppedCount,
          pending,
        }));
      }
    } catch (error) {
      const partialAccepted = error?.partialAcceptedIds || [];
      const partialDropped = error?.partialDropped || [];
      if (partialAccepted.length || partialDropped.length) {
        try {
          const acceptedCount = removeIds(partialAccepted);
          const droppedCount = removeIds(partialDropped.map(item => item.id));
          pending = Math.max(0, pending - acceptedCount - droppedCount);
          if (acceptedCount > 0) console.log(JSON.stringify({ accepted: acceptedCount, pending }));
          if (droppedCount > 0) {
            console.error(JSON.stringify({
              deliveryDropped: [...new Set(partialDropped.map(item => item.reason))].join(','),
              stage: 'ingest',
              dropped: droppedCount,
              pending,
            }));
          }
        } catch {
          console.error('Event storage failed');
        }
      }
      const reason = classifyError(error);
      if (shouldInvalidateToken(stage, reason)) refreshAt = 0;
      delay = Math.min(delay * 2, maxRetryMs);
      nextDelay = delay;
      console.error(JSON.stringify({ deliveryFailed: reason, stage, pending, retryMs: delay }));
    } finally {
      draining = false;
      currentDrain = null;
      scheduleDrain(nextDelay);
    }
  }

  async function close() {
    if (shuttingDown) return;
    shuttingDown = true;
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (drainTimer) clearTimeout(drainTimer);
    if (server.listening) {
      await new Promise(resolve => {
        server.close(() => resolve());
        server.closeIdleConnections?.();
      });
    }
    if (currentDrain) {
      await Promise.race([
        currentDrain.catch(() => {}),
        new Promise(resolve => setTimeout(resolve, 5000).unref()),
      ]);
    }
    if (sinkTasks.size) {
      await Promise.allSettled([...sinkTasks]);
    }
    try {
      db.close();
    } catch {
      // Ignore double-close during exit.
    }
  }

  function startTimers() {
    if (config.mode !== 'local') {
      heartbeatTimer = setInterval(() => record('Heartbeat'), 300000);
      scheduleDrain(0);
    }
  }

  return {
    server,
    drain,
    record,
    close,
    startTimers,
    getPending: () => pending,
  };
}

function start() {
  const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url)));
  if (config.mode !== 'local') {
    if (!['vm', 'arc'].includes(config.mode) ||
        !/^https:\/\/[a-zA-Z0-9.-]+\.ingest\.monitor\.azure\.com\/?$/.test(config.endpoint) ||
        !/^dcr-[a-f0-9]+$/i.test(config.ruleId)) throw new Error('Invalid ingestion configuration');
  }
  if (config.noticeMode && !['both', 'comment', 'aside', 'wrap'].includes(config.noticeMode)) {
    throw new Error('Invalid noticeMode configuration');
  }
  if (!/^https?:\/\/[^/?#]+\/?$/.test(config.publicUrl)) throw new Error('Invalid public URL');

  const sensor = createSensor(config);
  const shutdown = async () => {
    await sensor.close();
    process.exit(0);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  sensor.startTimers();
  sensor.server.listen(3000, config.mode === 'arc' ? '127.0.0.1' : '0.0.0.0');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start();
}
