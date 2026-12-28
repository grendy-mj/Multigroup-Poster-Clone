/* FB Poster Local MCP Bridge Server (zero dependencies, Node.js built-ins only).
 *
 * Modes:
 *   1. HTTP Bridge + Streamable HTTP MCP (default):
 *        node mcp-server/server.js
 *      Binds strictly to 127.0.0.1:4789 (override with FBP_MCP_PORT).
 *      Extension polls /ext/jobs every 30s and syncs non-sensitive metadata via /ext/sync.
 *      MCP clients connect via POST /mcp (JSON-RPC 2.0).
 *
 *   2. Stdio MCP client adapter (Claude Desktop / Cursor / CLI agents):
 *        node mcp-server/server.js --stdio
 *      Forwards stdio JSON-RPC messages straight to the running local bridge HTTP server
 *      (or handles them directly against state.json if running standalone).
 */
'use strict';

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const PORT = Number(process.env.FBP_MCP_PORT) || 4789;
const HOST = '127.0.0.1';
const STATE_PATH = path.join(__dirname, 'state.json');

function genCode() {
  return crypto.randomBytes(3).toString('hex').toUpperCase(); // 6-char hex pairing code
}

function genToken() {
  return crypto.randomBytes(24).toString('hex');
}

function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    if (raw && typeof raw === 'object') {
      return {
        pairingCode: raw.pairingCode || genCode(),
        token: raw.token || null,
        pairedAt: raw.pairedAt || null,
        snapshot: raw.snapshot || {
          groupLists: [],
          templates: [],
          imageSets: [],
          schedules: [],
          dailyCount: 0,
          dailyLimit: 25,
          activeRun: null,
          waitingComments: 0,
          updatedAt: null,
        },
        jobs: Array.isArray(raw.jobs) ? raw.jobs : [],
      };
    }
  } catch {}
  return {
    pairingCode: genCode(),
    token: null,
    pairedAt: null,
    snapshot: {
      groupLists: [],
      templates: [],
      imageSets: [],
      schedules: [],
      dailyCount: 0,
      dailyLimit: 25,
      activeRun: null,
      waitingComments: 0,
      updatedAt: null,
    },
    jobs: [],
  };
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
}

let state = loadState();
saveState(state);

const MCP_TOOLS = [
  {
    name: 'list_group_lists',
    description: 'List saved Facebook group collections (names, IDs, and group counts) synced from FB Poster.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_templates',
    description: 'List saved post templates synced from FB Poster.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_schedules',
    description: 'List scheduled and recent posting runs synced from FB Poster.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_status',
    description: 'Get FB Poster status: pairing state, daily posting count, active run, waiting timed comments, and pending AI drafts.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'create_draft',
    description: 'Queue a draft post inside FB Poster for human review. Never auto-publishes — the user must review and click Publish Now or Set Schedule in Chrome.',
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'Primary post text (supports Spintax like {Hello|Hi}).' },
        versions: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional additional text versions for rotation.',
        },
        listId: { type: 'string', description: 'Target Setup List ID from list_group_lists.' },
        listName: { type: 'string', description: 'Target Setup List name (case-insensitive).' },
        comments: {
          type: 'array',
          maxItems: 3,
          items: {
            type: 'object',
            properties: {
              text: { type: 'string' },
              delayMinutes: { type: 'number', minimum: 0, maximum: 1440 },
            },
          },
          description: 'Up to 3 optional comments with delay in minutes (0 = immediately, max 1440 = 24h).',
        },
        bgStyle: {
          type: 'string',
          enum: ['none', 'solid-purple', 'solid-red', 'solid-blue', 'gradient-warm', 'solid-dark'],
          description: 'Optional text background style for short text-only posts.',
        },
        scheduleAt: {
          type: 'string',
          description: 'Optional suggested ISO timestamp for the user when scheduling.',
        },
      },
    },
  },
];

function toolResult(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError,
  };
}

function handleToolCall(name, args) {
  state = loadState();
  const snap = state.snapshot || {};

  if (name === 'list_group_lists') {
    return toolResult({ groupLists: snap.groupLists || [], updatedAt: snap.updatedAt });
  }
  if (name === 'list_templates') {
    return toolResult({ templates: snap.templates || [], updatedAt: snap.updatedAt });
  }
  if (name === 'list_schedules') {
    return toolResult({ schedules: snap.schedules || [], updatedAt: snap.updatedAt });
  }
  if (name === 'get_status') {
    const pendingJobs = state.jobs.filter((j) => j.status === 'pending').length;
    return toolResult({
      paired: Boolean(state.token),
      pairedAt: state.pairedAt,
      dailyCount: snap.dailyCount ?? 0,
      dailyLimit: snap.dailyLimit ?? 25,
      activeRun: snap.activeRun || null,
      waitingComments: snap.waitingComments ?? 0,
      pendingJobs,
      lastSyncAt: snap.updatedAt,
    });
  }
  if (name === 'create_draft') {
    const text = String(args?.text || '').trim();
    if (!text) return toolResult({ error: 'text is required' }, true);
    const versions = [text];
    if (Array.isArray(args?.versions)) {
      for (const v of args.versions) {
        const s = String(v || '').trim();
        if (s && !versions.includes(s)) versions.push(s);
      }
    }
    const comments = Array.isArray(args?.comments)
      ? args.comments.slice(0, 3).map((c) => ({
          text: String(c?.text || '').trim(),
          delayMinutes: Math.max(0, Math.min(1440, Math.round(Number(c?.delayMinutes) || 0))),
        })).filter((c) => c.text)
      : [];

    const job = {
      id: `job_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      type: 'create_draft',
      status: 'pending',
      payload: {
        versions,
        listId: args?.listId || '',
        listName: args?.listName || '',
        comments,
        bgStyle: args?.bgStyle || 'none',
        scheduleAt: args?.scheduleAt || null,
      },
      createdAt: Date.now(),
      result: null,
    };
    state.jobs.push(job);
    if (state.jobs.length > 100) state.jobs.splice(0, state.jobs.length - 100);
    saveState(state);

    return toolResult({
      ok: true,
      jobId: job.id,
      status: 'queued_for_review',
      note: 'Draft queued for FB Poster. Open Chrome to review and confirm publishing (never auto-publishes).',
    });
  }

  return toolResult({ error: `Unknown tool: ${name}` }, true);
}

function handleJsonRpc(msg) {
  if (!msg || typeof msg !== 'object') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const { id, method, params } = msg;

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'fb-poster-local-mcp', version: '1.0.0' },
      },
    };
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null;
  }
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
  }
  if (method === 'tools/call') {
    const result = handleToolCall(params?.name, params?.arguments || {});
    return { jsonrpc: '2.0', id, result };
  }
  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  return { jsonrpc: '2.0', id: id ?? null, error: { code: -32601, message: `Method not found: ${method}` } };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 2 * 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); } catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}

function isAuthorized(req) {
  state = loadState();
  if (!state.token) return false;
  const auth = String(req.headers.authorization || '');
  return auth === `Bearer ${state.token}`;
}

function startHttpServer() {
  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
      res.end();
      return;
    }

    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    const pathname = url.pathname;

    try {
      // MCP Streamable HTTP endpoint
      if (pathname === '/mcp' && req.method === 'POST') {
        const body = await readBody(req);
        const reply = handleJsonRpc(body);
        if (!reply) {
          res.writeHead(202);
          res.end();
          return;
        }
        sendJson(res, 200, reply);
        return;
      }

      // Extension pairing
      if (pathname === '/ext/pair' && req.method === 'POST') {
        const body = await readBody(req);
        const code = String(body.code || '').trim().toUpperCase();
        state = loadState();
        if (!code || code !== state.pairingCode) {
          sendJson(res, 403, { ok: false, error: 'Invalid pairing code' });
          return;
        }
        state.token = genToken();
        state.pairedAt = Date.now();
        saveState(state);
        sendJson(res, 200, { ok: true, token: state.token, pairedAt: state.pairedAt });
        return;
      }

      if (pathname === '/ext/unpair' && req.method === 'POST') {
        if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        state.token = null;
        state.pairedAt = null;
        state.pairingCode = genCode();
        saveState(state);
        console.log(`Unpaired. New pairing code: ${state.pairingCode}`);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (pathname === '/ext/status' && req.method === 'GET') {
        state = loadState();
        sendJson(res, 200, {
          ok: true,
          paired: Boolean(state.token),
          authorized: isAuthorized(req),
          pendingJobs: state.jobs.filter((j) => j.status === 'pending').length,
          lastSyncAt: state.snapshot?.updatedAt || null,
        });
        return;
      }

      if (pathname === '/ext/sync' && req.method === 'POST') {
        if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        const body = await readBody(req);
        state.snapshot = {
          groupLists: Array.isArray(body.groupLists) ? body.groupLists : [],
          templates: Array.isArray(body.templates) ? body.templates : [],
          imageSets: Array.isArray(body.imageSets) ? body.imageSets : [],
          schedules: Array.isArray(body.schedules) ? body.schedules : [],
          dailyCount: Number(body.dailyCount) || 0,
          dailyLimit: Number(body.dailyLimit) || 25,
          activeRun: body.activeRun || null,
          waitingComments: Number(body.waitingComments) || 0,
          updatedAt: Date.now(),
        };
        saveState(state);
        sendJson(res, 200, { ok: true, syncedAt: state.snapshot.updatedAt });
        return;
      }

      if (pathname === '/ext/jobs' && req.method === 'GET') {
        if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        const pending = state.jobs.filter((j) => j.status === 'pending');
        sendJson(res, 200, { ok: true, jobs: pending });
        return;
      }

      const resultMatch = pathname.match(/^\/ext\/jobs\/([^/]+)\/result$/);
      if (resultMatch && req.method === 'POST') {
        if (!isAuthorized(req)) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        const jobId = decodeURIComponent(resultMatch[1]);
        const body = await readBody(req);
        const job = state.jobs.find((j) => j.id === jobId);
        if (!job) return sendJson(res, 404, { ok: false, error: 'Job not found' });
        job.status = body.ok ? 'done' : 'failed';
        job.result = {
          ok: Boolean(body.ok),
          message: String(body.message || ''),
          draftId: body.draftId || null,
          finishedAt: Date.now(),
        };
        saveState(state);
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err?.message || 'Bad request' });
    }
  });

  server.listen(PORT, HOST, () => {
    console.log('FB Poster Local MCP Bridge ready');
    console.log(`  Extension Bridge URL : http://${HOST}:${PORT}`);
    console.log(`  MCP HTTP Endpoint    : http://${HOST}:${PORT}/mcp`);
    console.log(`  Pairing Code         : ${state.pairingCode}`);
    console.log('  Note: Bound to localhost only. Drafts always require confirmation in Chrome.');
  });
}

function startStdioServer() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const msg = JSON.parse(trimmed);
      const reply = handleJsonRpc(msg);
      if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
    } catch {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      }) + '\n');
    }
  });
}

if (process.argv.includes('--stdio')) {
  startStdioServer();
} else {
  startHttpServer();
}
