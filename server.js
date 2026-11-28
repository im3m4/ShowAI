import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { digest, openMissions, RequestError } from './missions.js';
import { openBlobMissions } from './blob-missions.js';
import { handleMcp, rpcError, supportsVersion } from './mcp.js';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
].map(([url, [filename, type]]) => [
  url, [readFileSync(new URL(`./public/${filename}`, import.meta.url)), type],
]));

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'Se requiere application/json.');
  }
  if (Number(req.headers['content-length']) > 163840) throw new RequestError(413, 'Solicitud demasiado grande.');
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 163840) {
      req.resume();
      throw new RequestError(413, 'Solicitud demasiado grande.');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError(400, 'JSON inválido.');
  }
}

const matches = (received, expected) => typeof received === 'string' &&
  timingSafeEqual(Buffer.from(digest(received)), Buffer.from(digest(expected)));

async function serveMcp(req, res, store) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return json(res, 405, rpcError(null, -32000, 'Method not allowed'));
  }
  const version = req.headers['mcp-protocol-version'];
  if (version && !supportsVersion(version)) {
    return json(res, 400, rpcError(null, -32600, 'Unsupported MCP protocol version'));
  }
  try {
    const result = await handleMcp(await readJson(req), store);
    if (!result) return res.writeHead(202).end();
    return json(res, 200, result);
  } catch (error) {
    if (!(error instanceof RequestError)) throw error;
    return json(res, error.status, rpcError(null, error.status === 400 ? -32700 : -32600, error.message));
  }
}

export function showaiServer({
  dbPath = './data/showai.sqlite', publicOrigin, accessKey, dataStore,
} = {}) {
  const usesBlob = process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN;
  const store = dataStore || (usesBlob ? openBlobMissions() : openMissions(dbPath));
  const allowedOrigin = publicOrigin && new URL(publicOrigin).origin;
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
    const pathname = new URL(req.url || '/', 'http://showai.local').pathname;
    const isMcp = pathname === '/mcp';
    try {
      const { origin, host } = req.headers;
      const protocol = req.headers['x-forwarded-proto'] || 'http';
      const requestOrigin = host && `${protocol}://${host}`;
      const localOrigin = /^localhost:\d+$|^127\.0\.0\.1:\d+$|^\[::1\]:\d+$/.test(host ?? '') && `http://${host}`;
      if (origin && origin !== allowedOrigin && origin !== requestOrigin && origin !== localOrigin) {
        return isMcp
          ? json(res, 403, rpcError(null, -32000, 'Origin not allowed'))
          : json(res, 403, { error: 'Origen no autorizado.' });
      }
      if (isMcp) return await serveMcp(req, res, store);
      if (req.method === 'GET' && assets.has(pathname)) {
        const [body, type] = assets.get(pathname);
        return res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` }).end(body);
      }
      if (req.method === 'POST' && pathname === '/api/workspaces') {
        const body = await readJson(req);
        if (accessKey && !matches(body?.accessKey, accessKey)) {
          throw new RequestError(403, 'Clave de acceso incorrecta.');
        }
        return json(res, 201, { key: await store.enroll() });
      }
      if (pathname.startsWith('/api/')) {
        const workspace = await store.workspace(req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1]);
        if (pathname === '/api/missions') {
          if (req.method === 'GET') return json(res, 200, await store.list(workspace));
          if (req.method === 'POST') return json(res, 201, await store.create(workspace, await readJson(req)));
        }
        if (req.method === 'POST' && pathname === '/api/tickets') {
          return json(res, 201, await store.issue(workspace));
        }
        const missionTicket = pathname.match(/^\/api\/missions\/([a-f0-9-]{36})\/tickets$/);
        if (req.method === 'POST' && missionTicket) {
          const body = await readJson(req);
          return json(res, 201, await store.issue(workspace, missionTicket[1], body?.step));
        }
      }
      return json(res, 404, { error: 'Página no encontrada.' });
    } catch (error) {
      if (!(error instanceof RequestError)) console.error('ShowAI:', error.name);
      if (res.headersSent || res.destroyed) return;
      const status = error.status || 500;
      if (isMcp) return json(res, status, rpcError(null, -32603, 'Internal error'));
      return json(res, status, { error: error.status ? error.message : 'Error interno de ShowAI.' });
    }
  });
  server.once('close', () => store.close());
  return server;
}

let runtimeServer;

export default function handler(request, response) {
  runtimeServer ||= showaiServer({ accessKey: process.env.SHOWAI_ACCESS_KEY });
  return new Promise((resolve, reject) => {
    response.once('finish', resolve);
    response.once('error', reject);
    runtimeServer.emit('request', request, response);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { HOST = '127.0.0.1', PORT = '3000', SHOWAI_DB, SHOWAI_ORIGIN, SHOWAI_ACCESS_KEY } = process.env;
  const publicServer = !['127.0.0.1', 'localhost', '::1'].includes(HOST) || SHOWAI_ORIGIN;
  if (publicServer && (!SHOWAI_ORIGIN || !SHOWAI_ACCESS_KEY || SHOWAI_ACCESS_KEY.length < 24)) {
    throw new Error('Configura SHOWAI_ORIGIN y SHOWAI_ACCESS_KEY (mínimo 24 caracteres) para exponer ShowAI.');
  }
  showaiServer({ dbPath: SHOWAI_DB, publicOrigin: SHOWAI_ORIGIN, accessKey: SHOWAI_ACCESS_KEY })
    .listen(Number(PORT), HOST, () => console.log(`ShowAI escuchando en ${HOST}:${PORT}`));
}
