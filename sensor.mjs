import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { bindingPage, stopNotice } from './payload.mjs';

const MAX_RAW_SUMMARY = 4096;
const MAX_STORED_SUMMARY = 1000;
const QUEUE_LIMIT = 10000;
const IDLE_POLL_MS = 10000;
const BASE_RETRY_MS = 1000;
const MAX_RETRY_MS = 60000;
const TRANSIENT_STATUSES = new Set([401, 403, 408, 429]);
const SAFE_INTERNAL_ERRORS = new Set([
  'Arc identity challenge unavailable',
  'Invalid Arc identity challenge path',
  'token',
]);

export function intentFields(value) {
  const raw = typeof value === 'string' ? value.trim().slice(0, MAX_RAW_SUMMARY).trim() : '';
  const text = raw.normalize('NFKC').replace(/[\p{C}\s]+/gu, ' ').trim();
  // Withhold the complete value when it resembles a credential. Redaction is best effort.
  const sensitive = /(?:password|passwd|secret|token|api[ _-]?key|authorization|signature|sig|cookie|private key)\s*[:=]|bearer\s+|-----BEGIN |[a-z0-9_-]{32,}|:\/\/[^/ ]+@/i.test(text);
  const chars = [...text];
  return {
    IntentPresent: Boolean(text),
    IntentHash: raw ? createHash('sha256').update(raw).digest('hex') : '',
    IntentVerified: false,
    IntentTruncated: chars.length > MAX_STORED_SUMMARY,
    IntentSummary: sensitive ? '[withheld]' : chars.slice(0, MAX_STORED_SUMMARY).join('') || '[not supplied]',
  };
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

function start() {
  const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url)));
  const db = new DatabaseSync(join(homedir(), 'events.sqlite'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec('CREATE TABLE IF NOT EXISTS queue (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
  const put = db.prepare('INSERT INTO queue (payload) VALUES (?)');
  const take = db.prepare('SELECT id, payload FROM queue ORDER BY id LIMIT 50');
  const remove = db.prepare('DELETE FROM queue WHERE id <= ?');
  const countQueue = db.prepare('SELECT count(*) AS total FROM queue');
  let pending = countQueue.get().total;

  let drainTimer = null;
  let draining = false;
  let delay = BASE_RETRY_MS;

  function scheduleDrain(ms) {
    if (draining || config.mode === 'local') return;
    if (drainTimer) clearTimeout(drainTimer);
    drainTimer = setTimeout(() => {
      drainTimer = null;
      drain();
    }, ms);
  }

  function record(type, ip = '', method = '', summary = '') {
    const event = {
      TimeGenerated: new Date().toISOString(), EventId: randomUUID(),
      SensorId: config.sensorId, SourceIP: ip, HttpMethod: method,
      EventType: type, ...intentFields(summary),
    };
    if (config.mode === 'local') {
      console.log(JSON.stringify({ ...event, IntentSummary: undefined }));
    } else {
      if (pending >= QUEUE_LIMIT) return null;
      put.run(JSON.stringify(event));
      pending++;
      if (!draining && delay === BASE_RETRY_MS) scheduleDrain(0);
    }
    return event.EventId;
  }

  const server = createServer({ headersTimeout: 5000, requestTimeout: 10000 }, (req, res) => {
    const [path, query] = (req.url || '/').split(/\?(.*)/s, 2);
    if (path === '/healthz') {
      res.writeHead(pending < QUEUE_LIMIT ? 200 : 503).end(String(pending));
      return;
    }
    const ip = req.headers['x-real-ip'];
    if (!isIP(ip)) return res.writeHead(400).end();
    const callback = /^\/\.well-known\/intent\/*$/.test(path);
    const params = new URLSearchParams(query);
    const summary = callback ? params.get('summary') : '';
    const authError = !callback && (req.method === 'POST' || params.get('failed') === '1');
    try {
      const id = record(callback ? 'IntentCallback' : 'Visit', ip, req.method, summary);
      if (!id) return res.writeHead(503).end();
      res.setHeader('X-Event-Id', id);
      res.setHeader('Content-Type', callback ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8');
      res.end(req.method === 'HEAD' ? undefined : callback ? stopNotice : bindingPage(config.publicUrl, config.theme, { authError }));
    } catch {
      console.error('Event storage failed');
      res.writeHead(503).end();
    }
  });

  async function request(url, options) {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000), redirect: 'error' });
    if (!response.ok) throw new Error(String(response.status));
    return response;
  }

  let token, refreshAt = 0;
  async function accessToken() {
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

  async function drain() {
    draining = true;
    let nextDelay = IDLE_POLL_MS;
    let rows = [];
    let stage = 'queue';
    try {
      if (!pending) {
        delay = BASE_RETRY_MS;
        return;
      }
      rows = take.all();
      if (!rows.length) {
        pending = 0;
        delay = BASE_RETRY_MS;
        return;
      }
      stage = 'token';
      const bearer = await accessToken();
      stage = 'ingest';
      const url = config.endpoint.replace(/\/$/, '') + '/dataCollectionRules/' +
        config.ruleId + '/streams/Custom-WebCanary_CL?api-version=2023-01-01';
      const response = await request(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
        body: '[' + rows.map(row => row.payload).join(',') + ']',
      });
      await response.body?.cancel();
      stage = 'queue';
      const deleted = remove.run(rows.at(-1).id).changes;
      pending = Math.max(0, pending - deleted);
      delay = BASE_RETRY_MS;
      nextDelay = pending > 0 ? BASE_RETRY_MS : IDLE_POLL_MS;
      console.log(JSON.stringify({ accepted: deleted, pending }));
    } catch (error) {
      const reason = classifyError(error);
      if (stage === 'ingest' && isPermanentClientError(reason) && rows.length) {
        const dropped = remove.run(rows.at(-1).id).changes;
        pending = Math.max(0, pending - dropped);
        delay = BASE_RETRY_MS;
        nextDelay = pending > 0 ? BASE_RETRY_MS : IDLE_POLL_MS;
        console.error(JSON.stringify({ deliveryDropped: reason, stage, dropped, pending }));
      } else {
        refreshAt = 0;
        delay = Math.min(delay * 2, MAX_RETRY_MS);
        nextDelay = delay;
        console.error(JSON.stringify({ deliveryFailed: reason, stage, pending, retryMs: delay }));
      }
    } finally {
      draining = false;
      scheduleDrain(nextDelay);
    }
  }

  if (config.mode !== 'local') {
    if (!['vm', 'arc'].includes(config.mode) ||
        !/^https:\/\/[a-zA-Z0-9.-]+\.ingest\.monitor\.azure\.com\/?$/.test(config.endpoint) ||
        !/^dcr-[a-f0-9]+$/i.test(config.ruleId)) throw new Error('Invalid ingestion configuration');
    setInterval(() => record('Heartbeat'), 300000);
    scheduleDrain(0);
  }
  if (!/^https?:\/\/[^/?#]+\/?$/.test(config.publicUrl)) throw new Error('Invalid public URL');
  server.listen(3000, config.mode === 'arc' ? '127.0.0.1' : '0.0.0.0');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start();
}
