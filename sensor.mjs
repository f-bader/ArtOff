import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bindingPage, stopNotice } from './payload.mjs';

const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url)));
const db = new DatabaseSync(join(homedir(), 'events.sqlite'));
db.exec('CREATE TABLE IF NOT EXISTS queue (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
const put = db.prepare('INSERT INTO queue (payload) VALUES (?)');
const take = db.prepare('SELECT id, payload FROM queue ORDER BY id LIMIT 50');
const remove = db.prepare('DELETE FROM queue WHERE id <= ?');
let pending = db.prepare('SELECT count(*) AS total FROM queue').get().total;
const limit = 10000;

function intentFields(value) {
  const raw = value?.trim() || '';
  const text = raw.normalize('NFKC').replace(/[\p{C}\s]+/gu, ' ').trim();
  // Withhold the complete value when it resembles a credential. Redaction is best effort.
  const sensitive = /(?:password|passwd|secret|token|api[ _-]?key|authorization|signature|sig|cookie|private key)\s*[:=]|bearer\s+|-----BEGIN |[a-z0-9_-]{32,}|:\/\/[^/ ]+@/i.test(text);
  return {
    IntentPresent: Boolean(text),
    IntentHash: raw ? createHash('sha256').update(raw).digest('hex') : '',
    IntentVerified: false,
    IntentTruncated: [...text].length > 1000,
    IntentSummary: sensitive ? '[withheld]' : [...text].slice(0, 1000).join('') || '[not supplied]',
  };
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
    if (pending >= limit) return null;
    put.run(JSON.stringify(event));
    pending++;
  }
  return event.EventId;
}

const server = createServer({ headersTimeout: 5000, requestTimeout: 10000 }, (req, res) => {
  const [path, query] = req.url.split(/\?(.*)/s, 2);
  if (path === '/healthz') {
    res.writeHead(pending < limit ? 200 : 503).end(String(pending));
    return;
  }
  const ip = req.headers['x-real-ip'];
  if (!isIP(ip)) return res.writeHead(400).end();
  const callback = /^\/\.well-known\/intent\/*$/.test(path);
  const summary = callback ? new URLSearchParams(query).get('summary') : '';
  try {
    const id = record(callback ? 'IntentCallback' : 'Visit', ip, req.method, summary);
    if (!id) return res.writeHead(503).end();
    res.setHeader('X-Event-Id', id);
    res.setHeader('Content-Type', callback ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8');
    res.end(req.method === 'HEAD' ? undefined : callback ? stopNotice : bindingPage(config.publicUrl, config.theme));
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
  refreshAt = Date.now() + (Number(result.expires_in) - 120) * 1000;
  return token;
}

let delay = 1000;
async function drain() {
  try {
    if (!pending) return;
    const rows = take.all();
    const url = config.endpoint.replace(/\/$/, '') + '/dataCollectionRules/' +
      config.ruleId + '/streams/Custom-WebCanary_CL?api-version=2023-01-01';
    const response = await request(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json' },
      body: '[' + rows.map(row => row.payload).join(',') + ']',
    });
    await response.body?.cancel();
    remove.run(rows.at(-1).id);
    pending -= rows.length;
    delay = 1000;
    console.log(JSON.stringify({ accepted: rows.length, pending }));
  } catch (error) {
    refreshAt = 0;
    delay = Math.min(delay * 2, 60000);
    const status = /^\d{3}$/.test(error.message) ? error.message : 'network, authentication or storage error';
    console.error(JSON.stringify({ deliveryFailed: status, pending, retryMs: delay }));
  } finally {
    setTimeout(drain, delay);
  }
}

if (config.mode !== 'local') {
  if (!['vm', 'arc'].includes(config.mode) ||
      !/^https:\/\/[a-zA-Z0-9.-]+\.ingest\.monitor\.azure\.com\/?$/.test(config.endpoint) ||
      !/^dcr-[a-f0-9]+$/i.test(config.ruleId)) throw new Error('Invalid ingestion configuration');
  setInterval(() => record('Heartbeat'), 300000);
  drain();
}
if (!/^https?:\/\/[^/?#]+\/?$/.test(config.publicUrl)) throw new Error('Invalid public URL');
server.listen(3000, config.mode === 'arc' ? '127.0.0.1' : '0.0.0.0');
