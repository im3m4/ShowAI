import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { showaiServer } from '../server.js';

const enrollment = 'test-only-enrollment-1234567';
const mission = {
  title: 'Plan de lanzamiento',
  goal: 'Preparar una propuesta con fuentes.',
  steps: [
    { role: 'Investigación', assistant: 'Claude', task: 'Reúne las fuentes.' },
    { role: 'Síntesis', assistant: 'ChatGPT', task: 'Integra la evidencia.' },
  ],
};

// Exercise the HTTP handler without requiring a listening socket.
function request(server, url, { method = 'GET', key, headers = {}, body } = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  Object.assign(req, { url, method, headers: {
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    ...(key ? { authorization: 'Bearer ' + key } : {}), ...headers,
  } });
  return new Promise(resolve => {
    const response = { status: 200, headers: {} };
    const res = {
      setHeader(name, value) { response.headers[name.toLowerCase()] = value; },
      writeHead(status, headers = {}) {
        response.status = status;
        for (const [name, value] of Object.entries(headers)) this.setHeader(name, value);
        return this;
      },
      end(raw) {
        const type = response.headers['content-type'];
        response.data = raw && type?.startsWith('application/json') ? JSON.parse(raw) : raw;
        resolve(response);
      },
    };
    server.emit('request', req, res);
  });
}

const post = (server, path, body, key) => request(server, path, { method: 'POST', body, key });
const rpc = (server, method, params, id = 1) => post(server, '/mcp', { jsonrpc: '2.0', id, method, params });
async function call(server, name, args) {
  const { status, data } = await rpc(server, 'tools/call', { name, arguments: args });
  assert.equal(status, 200);
  return data.result;
}
async function workspace(server) {
  const { status, data } = await post(server, '/api/workspaces', { accessKey: enrollment });
  assert.equal(status, 201);
  return data.key;
}

test('serves the organizer and negotiates MCP Streamable HTTP', async () => {
  const server = showaiServer({ dbPath: ':memory:', accessKey: enrollment });
  try {
    const page = await request(server, '/');
    assert.equal(page.status, 200);
    assert.match(page.data.toString(), /Organizador de misiones/);
    assert.equal((await request(server, '/?share=temporary')).status, 200);
    const setup = await rpc(server, 'initialize', { protocolVersion: '2025-11-25' });
    assert.equal(setup.data.result.protocolVersion, '2025-11-25');
    assert.equal((await rpc(server, 'tools/list')).data.result.tools.length, 3);
    assert.equal((await post(server, '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
    assert.equal((await request(server, '/mcp')).status, 405);
    assert.equal((await request(server, '/mcp?share=temporary')).status, 405);
    assert.equal((await request(server, '/mcp', { headers: { origin: 'https://another.example' } })).status, 403);
    assert.equal((await post(server, '/api/workspaces', { accessKey: 'wrong' })).status, 403);
    assert.equal((await request(server, '/api/missions')).status, 401);
  } finally {
    server.emit('close');
  }
});

test('coordinates two assistants, handles retries and persists across restarts', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'showai-test-'));
  const config = { dbPath: join(folder, 'showai.db'), accessKey: enrollment };
  let server = showaiServer(config);
  try {
    const key = await workspace(server);
    const outsider = await workspace(server);
    const created = await post(server, '/api/missions', mission, key);
    assert.equal(created.status, 201);
    const path = '/api/missions/' + created.data.id + '/tickets';
    assert.equal((await post(server, path, { step: 0 }, outsider)).status, 404);
    assert.deepEqual((await request(server, '/api/missions', { key: outsider })).data, []);
    assert.equal((await post(server, path, { step: 1 }, key)).status, 409);
    const firstCode = (await post(server, path, { step: 0 }, key)).data.code;
    const code = (await post(server, path, { step: 0 }, key)).data.code;
    assert.equal((await call(server, 'showai_read_step', { code: firstCode })).isError, true);
    const first = await call(server, 'showai_read_step', { code });
    assert.deepEqual(first.structuredContent.previousResults, []);
    assert.equal(first.structuredContent.role, 'Investigación');
    const output = 'Fuentes verificadas';
    assert.deepEqual((await call(server, 'showai_submit_step', { code, output })).structuredContent,
      { saved: true, missionCompleted: false });
    assert.equal((await call(server, 'showai_submit_step', { code, output })).structuredContent.saved, true);
    assert.equal((await call(server, 'showai_submit_step', { code, output: 'Otra entrega' })).isError, true);
    assert.equal((await post(server, path, { step: 0 }, key)).status, 409);
    server.emit('close');
    server = showaiServer(config);
    const secondCode = (await post(server, path, { step: 1 }, key)).data.code;
    const second = await call(server, 'showai_read_step', { code: secondCode });
    assert.deepEqual(second.structuredContent.previousResults, [{ role: 'Investigación', output }]);
    assert.equal((await call(server, 'showai_submit_step', { code: secondCode, output: 'Propuesta final' }))
      .structuredContent.missionCompleted, true);
    const list = (await request(server, '/api/missions', { key })).data;
    assert.deepEqual(list[0].steps.map(step => step.output), [output, 'Propuesta final']);
    assert.equal((await post(server, path, { step: 1 }, key)).status, 409);
  } finally {
    server.emit('close');
    rmSync(folder, { recursive: true, force: true });
  }
});

test('creates from an AI chat using a single-use code', async () => {
  const server = showaiServer({ dbPath: ':memory:', accessKey: enrollment });
  try {
    const key = await workspace(server);
    const { code } = (await post(server, '/api/tickets', undefined, key)).data;
    assert.equal((await call(server, 'showai_read_step', { code })).isError, true);
    assert.equal((await call(server, 'showai_create_mission', { code, ...mission, steps: [] })).isError, true);
    const created = (await call(server, 'showai_create_mission', { code, ...mission })).structuredContent;
    const retried = (await call(server, 'showai_create_mission', { code, ...mission })).structuredContent;
    assert.deepEqual(created, retried);
    assert.equal((await request(server, '/api/missions', { key })).data.length, 1);
  } finally {
    server.emit('close');
  }
});
