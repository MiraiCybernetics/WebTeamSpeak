import { HttpError } from './errors.js';
import { randomId } from './security.js';

function nowIso() {
  return new Date().toISOString();
}

function cleanProfile(input) {
  const name = String(input.name || '').trim();
  const host = String(input.host || '').trim();
  const port = Number(input.port || 9987);
  const nickname = String(input.nickname || '').trim();
  const defaultChannel = String(input.defaultChannel || '').trim();

  if (!name || name.length > 80) throw new HttpError(400, '服务器名称不能为空且不能超过 80 个字符');
  if (!host || host.length > 255) throw new HttpError(400, '服务器地址不能为空且不能超过 255 个字符');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, '服务器端口无效');
  if (nickname.length > 64) throw new HttpError(400, '昵称不能超过 64 个字符');
  if (defaultChannel.length > 128) throw new HttpError(400, '默认频道不能超过 128 个字符');

  return { name, host, port, nickname, defaultChannel };
}

function publicProfile(profile) {
  return {
    id: profile.id,
    name: profile.name,
    host: profile.host,
    port: profile.port,
    nickname: profile.nickname,
    defaultChannel: profile.defaultChannel,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

export class ServerProfileService {
  constructor(store) {
    this.store = store;
  }

  async list(userId) {
    return this.store.read((db) => db.serverProfiles.filter((profile) => profile.userId === userId).map(publicProfile));
  }

  async create(userId, input) {
    const data = cleanProfile(input);
    const timestamp = nowIso();

    return this.store.mutate((db) => {
      const profile = {
        id: randomId('srv'),
        userId,
        ...data,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      db.serverProfiles.push(profile);
      return publicProfile(profile);
    });
  }

  async update(userId, profileId, input) {
    const data = cleanProfile(input);
    return this.store.mutate((db) => {
      const profile = db.serverProfiles.find((item) => item.id === profileId && item.userId === userId);
      if (!profile) throw new HttpError(404, '服务器配置不存在');
      Object.assign(profile, data, { updatedAt: nowIso() });
      return publicProfile(profile);
    });
  }

  async remove(userId, profileId) {
    await this.store.mutate((db) => {
      const before = db.serverProfiles.length;
      db.serverProfiles = db.serverProfiles.filter((item) => !(item.id === profileId && item.userId === userId));
      if (db.serverProfiles.length === before) throw new HttpError(404, '服务器配置不存在');
    });
  }

  async get(userId, profileId) {
    return this.store.read((db) => {
      const profile = db.serverProfiles.find((item) => item.id === profileId && item.userId === userId);
      if (!profile) throw new HttpError(404, '服务器配置不存在');
      return publicProfile(profile);
    });
  }
}
