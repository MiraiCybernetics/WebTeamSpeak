import { WebSocket } from 'ws';
import {
  COLOCATED_FORCE_HOST,
  COLOCATED_TEAMSPEAK,
  COLOCATED_TEAMSPEAK_HOST,
  COLOCATED_TEAMSPEAK_PORT,
} from '../config.js';
import { HttpError } from '../lib/errors.js';
import { TeamSpeakSession } from './session.js';

function wsSend(ws, type, payload) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type, payload }));
}

function safeConnection(input) {
  const colocated = COLOCATED_TEAMSPEAK;
  const colocatedForced = colocated && COLOCATED_FORCE_HOST;
  const host = colocatedForced
    ? COLOCATED_TEAMSPEAK_HOST
    : String(input.host || (colocated ? COLOCATED_TEAMSPEAK_HOST : '')).trim();
  const port = colocatedForced
    ? COLOCATED_TEAMSPEAK_PORT
    : Number(input.port || (colocated ? COLOCATED_TEAMSPEAK_PORT : 9987));
  const nickname = String(input.nickname || '').trim();
  const serverPassword = String(input.serverPassword || '');
  const defaultChannel = String(input.defaultChannel || '').trim();
  const defaultChannelPassword = String(input.defaultChannelPassword || '');

  if (colocated && !COLOCATED_TEAMSPEAK_HOST) throw new HttpError(500, '同机部署优化已启用，但 COLOCATED_TEAMSPEAK_HOST 未配置');
  if (!host) throw new HttpError(400, '服务器地址不能为空');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, '服务器端口无效');
  if (nickname.length > 64) throw new HttpError(400, '昵称不能超过 64 个字符');
  if (serverPassword.length > 256) throw new HttpError(400, '服务器密码过长');
  if (defaultChannel.length > 128) throw new HttpError(400, '默认频道过长');
  if (defaultChannelPassword.length > 256) throw new HttpError(400, '频道密码过长');

  return { host, port, nickname, serverPassword, defaultChannel, defaultChannelPassword, colocated, colocatedForced };
}

export class TeamSpeakManager {
  constructor({ authService }) {
    this.authService = authService;
    this.sessions = new Map();
  }

  get(userId) {
    return this.sessions.get(userId) || null;
  }

  async connect(user, input) {
    const connection = safeConnection(input);
    const identity = await this.authService.ensureIdentity(user.id, 8);
    await this.disconnect(user.id);

    const session = new TeamSpeakSession({
      userId: user.id,
      displayName: user.displayName || user.username,
      identityString: identity.identity,
      connection,
    });

    this.sessions.set(user.id, session);
    try {
      await session.connect();
      return session.getState();
    } catch (error) {
      this.sessions.delete(user.id);
      throw error;
    }
  }

  async disconnect(userId) {
    const session = this.get(userId);
    if (!session) return;
    this.sessions.delete(userId);
    await session.disconnect();
  }

  attachSocket(user, ws) {
    const session = this.get(user.id);
    if (session) session.attachSocket(ws);
    else wsSend(ws, 'ts.state', { status: 'disconnected', channels: [], clients: [], messages: [] });
  }

  async handleMessage(user, ws, message) {
    let envelope;
    try {
      envelope = JSON.parse(String(message));
    } catch {
      throw new HttpError(400, 'WebSocket 消息格式无效');
    }

    const type = envelope.type;
    const payload = envelope.payload || {};

    if (type === 'ts.connect') {
      const state = await this.connect(user, payload);
      const session = this.get(user.id);
      if (session) session.attachSocket(ws);
      wsSend(ws, 'ts.state', state);
      return;
    }

    if (type === 'ts.disconnect') {
      await this.disconnect(user.id);
      wsSend(ws, 'ts.state', { status: 'disconnected', channels: [], clients: [], messages: [] });
      return;
    }

    const session = this.get(user.id);
    if (!session) throw new HttpError(409, '尚未连接 TeamSpeak 服务器');

    if (type === 'ts.refresh') {
      await session.refreshState();
      wsSend(ws, 'ts.state', session.getState());
      return;
    }

    if (type === 'ts.join') {
      await session.joinChannel(payload.channelId, payload.password || '');
      return;
    }

    if (type === 'ts.text') {
      await session.sendText(payload.message, payload.targetMode || 2, payload.targetId || null);
      return;
    }

    if (type === 'voice.frame') {
      session.sendVoiceFrame(payload);
      return;
    }

    throw new HttpError(400, `未知 WebSocket 消息类型：${type}`);
  }

  async closeAll() {
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.allSettled(sessions.map((session) => session.disconnect()));
  }
}
