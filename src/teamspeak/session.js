import { EventEmitter } from 'node:events';
import {
  Client,
  clientMove,
  identityFromString,
  listChannels,
  listClients,
  noopLogger,
  sendTextMessage,
} from '@honeybbq/teamspeak-client';
import { MAX_CHAT_LENGTH } from '../config.js';
import { HttpError } from '../lib/errors.js';
import { randomId } from '../lib/security.js';

const MAX_MESSAGES = 300;
const DEFAULT_CODEC = 4;

function nowIso() {
  return new Date().toISOString();
}

function buildAddress(host, port) {
  const cleanHost = String(host || '').trim();
  const cleanPort = Number(port || 9987);
  if (!cleanHost) throw new HttpError(400, 'TeamSpeak 服务器地址不能为空');
  if (!Number.isInteger(cleanPort) || cleanPort < 1 || cleanPort > 65535) throw new HttpError(400, 'TeamSpeak 服务器端口无效');
  if (cleanHost.includes(':') && !cleanHost.startsWith('[')) return `[${cleanHost}]:${cleanPort}`;
  return `${cleanHost}:${cleanPort}`;
}

function stringId(value) {
  return typeof value === 'bigint' ? value.toString() : String(value ?? '');
}

function channelToJson(channel) {
  return {
    id: stringId(channel.id),
    parentId: stringId(channel.parentID),
    name: channel.name || `Channel ${stringId(channel.id)}`,
    description: channel.description || '',
  };
}

function clientToJson(client, selfClientId) {
  return {
    id: Number(client.id),
    nickname: client.nickname || `Client ${client.id}`,
    uid: client.uid || '',
    channelId: stringId(client.channelID),
    type: Number(client.type || 0),
    serverGroups: client.serverGroups || [],
    isSelf: Number(client.id) === Number(selfClientId),
  };
}

function safeNickname(value, fallback) {
  const nickname = String(value || fallback || 'WebTeamSpeak').trim();
  if (!nickname || nickname.length > 64) throw new HttpError(400, '昵称不能为空且不能超过 64 个字符');
  return nickname;
}

function safeText(value) {
  const text = String(value || '').trim();
  if (!text) throw new HttpError(400, '消息不能为空');
  if (text.length > MAX_CHAT_LENGTH) throw new HttpError(400, `消息不能超过 ${MAX_CHAT_LENGTH} 个字符`);
  return text;
}

function wsSend(ws, type, payload) {
  if (ws.readyState !== 1) return;
  ws.send(JSON.stringify({ type, payload }));
}

export class TeamSpeakSession extends EventEmitter {
  constructor({ userId, displayName, identityString, connection }) {
    super();
    this.userId = userId;
    this.displayName = displayName;
    this.identityString = identityString;
    this.connection = connection;
    this.client = null;
    this.status = 'disconnected';
    this.connectedAt = null;
    this.channels = [];
    this.clients = [];
    this.messages = [];
    this.sockets = new Set();
    this.lastError = null;
    this.host = connection.host;
    this.port = Number(connection.port || 9987);
    this.colocated = Boolean(connection.colocated);
    this.colocatedForced = Boolean(connection.colocatedForced);
    this.nickname = safeNickname(connection.nickname, displayName);
  }

  async connect() {
    const identity = identityFromString(this.identityString);
    const address = buildAddress(this.connection.host, this.connection.port);
    const options = {
      logger: noopLogger,
      serverPassword: String(this.connection.serverPassword || ''),
      defaultChannel: String(this.connection.defaultChannel || ''),
      defaultChannelPassword: String(this.connection.defaultChannelPassword || ''),
    };

    this.client = new Client(identity, address, this.nickname, options);
    this.status = 'connecting';
    this.registerClientEvents();
    this.broadcastState();

    try {
      await this.client.connect();
      await this.client.waitConnected(AbortSignal.timeout(20_000));
      this.status = 'connected';
      this.connectedAt = nowIso();
      await this.refreshState();
      this.addSystemMessage(`已连接 ${this.host}:${this.port}`);
      this.broadcastState();
      return this.getState();
    } catch (error) {
      this.status = 'disconnected';
      this.lastError = error.message;
      await this.client.disconnect().catch(() => {});
      this.broadcast('error', { message: error.message });
      throw error;
    }
  }

  registerClientEvents() {
    this.client.on('connected', () => {
      this.status = 'connected';
      this.connectedAt ||= nowIso();
      this.broadcastState();
    });

    this.client.on('disconnected', (error) => {
      this.status = 'disconnected';
      this.lastError = error?.message || null;
      this.addSystemMessage(error ? `连接已断开：${error.message}` : '连接已断开');
      this.broadcastState();
    });

    this.client.on('textMessage', (message) => {
      const item = {
        id: randomId('msg'),
        kind: 'text',
        direction: Number(message.invokerID) === this.selfClientId() ? 'outgoing' : 'incoming',
        at: nowIso(),
        fromId: Number(message.invokerID || 0),
        fromName: message.invokerName || 'unknown',
        fromUid: message.invokerUID || '',
        targetMode: Number(message.targetMode || 0),
        targetId: stringId(message.targetID),
        text: message.message || '',
      };
      this.pushMessage(item);
      this.broadcast('chat.message', item);
    });

    this.client.on('clientEnter', () => this.scheduleRefresh());
    this.client.on('clientLeave', () => this.scheduleRefresh());
    this.client.on('clientMoved', (event) => {
      if (Number(event.id) === this.selfClientId()) this.addSystemMessage(`已进入频道 ${stringId(event.targetChannelID)}`);
      this.scheduleRefresh();
    });
    this.client.on('kicked', (reason) => {
      this.addSystemMessage(`你已被踢出：${reason}`);
      this.scheduleRefresh();
    });
    this.client.on('poked', (event) => {
      const item = {
        id: randomId('msg'),
        kind: 'poke',
        direction: 'incoming',
        at: nowIso(),
        fromId: Number(event.invokerID || 0),
        fromName: event.invokerName || 'unknown',
        fromUid: event.invokerUID || '',
        text: event.message || '',
      };
      this.pushMessage(item);
      this.broadcast('chat.message', item);
    });
    this.client.on('voiceData', (voice) => {
      this.broadcast('voice.frame', {
        clientId: Number(voice.clientId),
        codec: Number(voice.codec || DEFAULT_CODEC),
        data: Buffer.from(voice.data).toString('base64'),
      });
    });
  }

  scheduleRefresh() {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(async () => {
      try {
        await this.refreshState();
        this.broadcastState();
      } catch (error) {
        this.broadcast('error', { message: error.message });
      }
    }, 250);
  }

  selfClientId() {
    try {
      return this.client?.clientID?.() || 0;
    } catch {
      return 0;
    }
  }

  currentChannelId() {
    try {
      return stringId(this.client?.channelID?.() || '');
    } catch {
      return '';
    }
  }

  async refreshState() {
    if (!this.client || this.status === 'disconnected') return this.getState();
    const [channels, clients] = await Promise.all([listChannels(this.client), listClients(this.client)]);
    const selfId = this.selfClientId();
    this.channels = channels.map(channelToJson);
    this.clients = clients.map((client) => clientToJson(client, selfId));
    return this.getState();
  }

  async joinChannel(channelId, password = '') {
    this.assertConnected();
    if (!channelId) throw new HttpError(400, '频道 ID 不能为空');
    await clientMove(this.client, this.selfClientId(), BigInt(channelId), String(password || ''));
    await this.refreshState();
    this.broadcastState();
  }

  async sendText(message, targetMode = 2, targetId = null) {
    this.assertConnected();
    const text = safeText(message);
    const mode = Number(targetMode || 2);
    let target = targetId ? BigInt(targetId) : 0n;

    if (mode === 2 && !targetId) target = BigInt(this.currentChannelId() || 0);
    if (mode === 3 && !targetId) target = 0n;
    if (mode !== 1 && mode !== 2 && mode !== 3) throw new HttpError(400, '消息目标类型无效');

    await sendTextMessage(this.client, mode, target, text);
    const item = {
      id: randomId('msg'),
      kind: 'text',
      direction: 'outgoing',
      at: nowIso(),
      fromId: this.selfClientId(),
      fromName: this.nickname,
      targetMode: mode,
      targetId: stringId(target),
      text,
    };
    this.pushMessage(item);
    this.broadcast('chat.message', item);
  }

  sendVoiceFrame({ data, codec }) {
    this.assertConnected();
    const buffer = Buffer.from(String(data || ''), 'base64');
    if (!buffer.length || buffer.length > 4096) return;
    this.client.sendVoice(new Uint8Array(buffer), Number(codec || DEFAULT_CODEC));
  }

  assertConnected() {
    if (!this.client || this.status !== 'connected') throw new HttpError(409, '尚未连接 TeamSpeak 服务器');
  }

  pushMessage(message) {
    this.messages.push(message);
    if (this.messages.length > MAX_MESSAGES) this.messages.splice(0, this.messages.length - MAX_MESSAGES);
  }

  addSystemMessage(text) {
    const item = { id: randomId('msg'), kind: 'system', at: nowIso(), text };
    this.pushMessage(item);
    this.broadcast('chat.message', item);
  }

  attachSocket(ws) {
    this.sockets.add(ws);
    ws.on('close', () => this.sockets.delete(ws));
    wsSend(ws, 'ts.state', this.getState());
  }

  broadcastState() {
    this.broadcast('ts.state', this.getState());
  }

  broadcast(type, payload) {
    for (const ws of this.sockets) wsSend(ws, type, payload);
  }

  getState() {
    return {
      status: this.status,
      host: this.host,
      port: this.port,
      colocated: this.colocated,
      colocatedForced: this.colocatedForced,
      nickname: this.nickname,
      connectedAt: this.connectedAt,
      lastError: this.lastError,
      selfClientId: this.selfClientId(),
      currentChannelId: this.currentChannelId(),
      channels: this.channels,
      clients: this.clients,
      messages: this.messages,
    };
  }

  async disconnect() {
    clearTimeout(this.refreshTimer);
    this.status = 'disconnected';
    if (this.client) await this.client.disconnect().catch(() => {});
    this.broadcastState();
    for (const ws of this.sockets) wsSend(ws, 'ts.disconnected', {});
    this.sockets.clear();
  }
}
