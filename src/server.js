import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { DB_PATH, PORT, PUBLIC_APP_CONFIG } from './config.js';
import { AuthService } from './lib/auth.js';
import { HttpError } from './lib/errors.js';
import { clearSessionCookie, getPathParts, getSessionToken, readJson, sendJson, serveStatic, sessionCookie } from './lib/http.js';
import { publicUser } from './lib/security.js';
import { ServerProfileService } from './lib/server-profiles.js';
import { JsonStore } from './lib/storage.js';
import { TeamSpeakManager } from './teamspeak/manager.js';

const store = new JsonStore(DB_PATH);
const auth = new AuthService(store);
const serverProfiles = new ServerProfileService(store);
const teamSpeak = new TeamSpeakManager({ authService: auth });

function wsSend(ws, type, payload) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type, payload }));
}

async function currentUser(request) {
  return auth.requireUser(getSessionToken(request));
}

async function handleAuthApi(request, response, parts) {
  if (request.method === 'POST' && parts[2] === 'register') {
    const user = await auth.register(await readJson(request));
    sendJson(response, 201, { user });
    return true;
  }

  if (request.method === 'POST' && parts[2] === 'login') {
    const { token, user } = await auth.login(await readJson(request));
    sendJson(response, 200, { user }, { 'Set-Cookie': sessionCookie(token) });
    return true;
  }

  if (request.method === 'POST' && parts[2] === 'logout') {
    await auth.logout(getSessionToken(request));
    sendJson(response, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
    return true;
  }

  if (request.method === 'GET' && parts[2] === 'me') {
    const user = await auth.userFromToken(getSessionToken(request));
    sendJson(response, 200, { user: publicUser(user) });
    return true;
  }

  return false;
}

async function handleAccountApi(request, response, parts) {
  const user = await currentUser(request);

  if (request.method === 'PATCH' && parts.length === 2) {
    const updated = await auth.updateProfile(user.id, await readJson(request));
    sendJson(response, 200, { user: updated });
    return true;
  }

  if (request.method === 'POST' && parts[2] === 'password') {
    await auth.changePassword(user.id, await readJson(request));
    await teamSpeak.disconnect(user.id);
    sendJson(response, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
    return true;
  }

  if (request.method === 'POST' && parts[2] === 'identity' && parts[3] === 'generate') {
    const input = await readJson(request);
    const result = await auth.regenerateIdentity(user.id, input.level || 8);
    await teamSpeak.disconnect(user.id);
    sendJson(response, 200, result);
    return true;
  }

  if (request.method === 'POST' && parts[2] === 'identity' && parts[3] === 'import') {
    const input = await readJson(request);
    const result = await auth.importIdentity(user.id, input.identity);
    await teamSpeak.disconnect(user.id);
    sendJson(response, 200, result);
    return true;
  }

  if (request.method === 'GET' && parts[2] === 'identity' && parts[3] === 'export') {
    sendJson(response, 200, await auth.exportIdentity(user.id));
    return true;
  }

  return false;
}

async function handleServerProfileApi(request, response, parts) {
  const user = await currentUser(request);

  if (request.method === 'GET' && parts.length === 2) {
    sendJson(response, 200, { servers: await serverProfiles.list(user.id) });
    return true;
  }

  if (request.method === 'POST' && parts.length === 2) {
    const profile = await serverProfiles.create(user.id, await readJson(request));
    sendJson(response, 201, { server: profile });
    return true;
  }

  if (request.method === 'PATCH' && parts.length === 3) {
    const profile = await serverProfiles.update(user.id, parts[2], await readJson(request));
    sendJson(response, 200, { server: profile });
    return true;
  }

  if (request.method === 'DELETE' && parts.length === 3) {
    await serverProfiles.remove(user.id, parts[2]);
    sendJson(response, 200, { ok: true });
    return true;
  }

  return false;
}

async function handleAdminApi(request, response, parts) {
  const user = await currentUser(request);

  if (request.method === 'GET' && parts[2] === 'users' && parts.length === 3) {
    sendJson(response, 200, { users: await auth.listUsers(user) });
    return true;
  }

  if (request.method === 'PATCH' && parts[2] === 'users' && parts.length === 4) {
    const updated = await auth.updateUser(user, parts[3], await readJson(request));
    sendJson(response, 200, { user: updated });
    return true;
  }

  return false;
}

async function handleTeamSpeakApi(request, response, parts) {
  const user = await currentUser(request);

  if (request.method === 'GET' && parts[2] === 'state') {
    const session = teamSpeak.get(user.id);
    sendJson(response, 200, { state: session?.getState() || { status: 'disconnected', channels: [], clients: [], messages: [] } });
    return true;
  }

  if (request.method === 'POST' && parts[2] === 'connect') {
    const state = await teamSpeak.connect(user, await readJson(request));
    sendJson(response, 200, { state });
    return true;
  }

  if (request.method === 'POST' && parts[2] === 'disconnect') {
    await teamSpeak.disconnect(user.id);
    sendJson(response, 200, { ok: true });
    return true;
  }

  return false;
}

async function handleApi(request, response, url) {
  const parts = getPathParts(url);
  if (parts[0] !== 'api') throw new HttpError(404, 'API 不存在');

  if (request.method === 'GET' && parts[1] === 'app' && parts[2] === 'config' && parts.length === 3) {
    sendJson(response, 200, PUBLIC_APP_CONFIG);
    return;
  }

  const handled =
    (parts[1] === 'auth' && (await handleAuthApi(request, response, parts))) ||
    (parts[1] === 'account' && (await handleAccountApi(request, response, parts))) ||
    (parts[1] === 'servers' && (await handleServerProfileApi(request, response, parts))) ||
    (parts[1] === 'admin' && (await handleAdminApi(request, response, parts))) ||
    (parts[1] === 'ts' && (await handleTeamSpeakApi(request, response, parts)));

  if (!handled) throw new HttpError(404, 'API 不存在');
}

async function handleRequest(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    await handleApi(request, response, url);
    return;
  }
  await serveStatic(response, url.pathname);
}

const server = http.createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    const statusCode = error.statusCode || 500;
    const message = error.message || '服务器内部错误';
    if (!response.headersSent) sendJson(response, statusCode, { error: message });
    else response.end();
  });
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });

server.on('upgrade', async (request, socket, head) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }

  try {
    const user = await auth.requireUser(getSessionToken(request));
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.user = user;
      wss.emit('connection', ws, request);
    });
  } catch {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
  }
});

wss.on('connection', (ws) => {
  const user = ws.user;
  wsSend(ws, 'auth.user', { user: publicUser(user) });
  teamSpeak.attachSocket(user, ws);

  ws.on('message', (message) => {
    teamSpeak.handleMessage(user, ws, message).catch((error) => {
      wsSend(ws, 'error', { message: error.message || 'WebSocket 操作失败' });
    });
  });
});

server.listen(PORT, () => {
  console.log(`WebTeamSpeak listening on http://localhost:${PORT}`);
});

async function shutdown() {
  await teamSpeak.closeAll();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
