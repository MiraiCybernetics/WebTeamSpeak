import { generateIdentity, getUidFromPublicKey, identityFromString } from '@honeybbq/teamspeak-client';
import { SESSION_TTL_MS } from '../config.js';
import { HttpError } from './errors.js';
import { hashPassword, hashToken, publicUser, randomId, randomToken, sanitizeUsername, verifyPassword } from './security.js';

function nowIso() {
  return new Date().toISOString();
}

function ensurePassword(password) {
  const value = String(password || '');
  if (value.length < 8) throw new HttpError(400, '密码至少需要 8 个字符');
  if (value.length > 200) throw new HttpError(400, '密码过长');
  return value;
}

function ensureUsername(username) {
  const value = sanitizeUsername(username);
  if (!/^[a-z0-9_.-]{3,32}$/.test(value)) {
    throw new HttpError(400, '用户名只能包含 3-32 位小写字母、数字、点、下划线或短横线');
  }
  return value;
}

function ensureDisplayName(value, fallback) {
  const name = String(value || fallback || '').trim();
  if (!name || name.length > 64) throw new HttpError(400, '显示名不能为空且不能超过 64 个字符');
  return name;
}

export class AuthService {
  constructor(store) {
    this.store = store;
  }

  async register({ username, password, displayName }) {
    const normalizedUsername = ensureUsername(username);
    const plainPassword = ensurePassword(password);
    const timestamp = nowIso();

    return this.store.mutate(async (db) => {
      if (db.users.some((user) => user.username === normalizedUsername)) {
        throw new HttpError(409, '用户名已存在');
      }

      const user = {
        id: randomId('usr'),
        username: normalizedUsername,
        displayName: ensureDisplayName(displayName, normalizedUsername),
        passwordHash: await hashPassword(plainPassword),
        role: db.users.length === 0 ? 'admin' : 'user',
        disabled: false,
        teamSpeakIdentity: null,
        teamSpeakIdentityUid: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      };

      db.users.push(user);
      return publicUser(user);
    });
  }

  async login({ username, password }) {
    const normalizedUsername = sanitizeUsername(username);
    const plainPassword = String(password || '');
    const token = randomToken();
    const tokenHash = hashToken(token);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();

    const user = await this.store.mutate(async (db) => {
      db.sessions = db.sessions.filter((session) => new Date(session.expiresAt).getTime() > Date.now());
      const existing = db.users.find((item) => item.username === normalizedUsername);
      if (!existing || existing.disabled || !(await verifyPassword(plainPassword, existing.passwordHash))) {
        throw new HttpError(401, '用户名或密码错误');
      }

      db.sessions.push({ tokenHash, userId: existing.id, createdAt: nowIso(), expiresAt });
      return publicUser(existing);
    });

    return { token, user };
  }

  async logout(token) {
    if (!token) return;
    const tokenHash = hashToken(token);
    await this.store.mutate((db) => {
      db.sessions = db.sessions.filter((session) => session.tokenHash !== tokenHash);
    });
  }

  async userFromToken(token) {
    if (!token) return null;
    const tokenHash = hashToken(token);

    return this.store.mutate((db) => {
      const now = Date.now();
      db.sessions = db.sessions.filter((session) => new Date(session.expiresAt).getTime() > now);
      const session = db.sessions.find((item) => item.tokenHash === tokenHash);
      if (!session) return null;
      const user = db.users.find((item) => item.id === session.userId && !item.disabled);
      return user || null;
    });
  }

  async requireUser(token) {
    const user = await this.userFromToken(token);
    if (!user) throw new HttpError(401, '需要登录');
    return user;
  }

  requireAdmin(user) {
    if (user.role !== 'admin') throw new HttpError(403, '需要管理员权限');
  }

  async updateProfile(userId, input) {
    return this.store.mutate((db) => {
      const user = db.users.find((item) => item.id === userId);
      if (!user) throw new HttpError(404, '用户不存在');
      user.displayName = ensureDisplayName(input.displayName, user.username);
      user.updatedAt = nowIso();
      return publicUser(user);
    });
  }

  async changePassword(userId, input) {
    const currentPassword = String(input.currentPassword || '');
    const nextPassword = ensurePassword(input.nextPassword);

    await this.store.mutate(async (db) => {
      const user = db.users.find((item) => item.id === userId);
      if (!user) throw new HttpError(404, '用户不存在');
      if (!(await verifyPassword(currentPassword, user.passwordHash))) throw new HttpError(403, '当前密码错误');
      user.passwordHash = await hashPassword(nextPassword);
      user.updatedAt = nowIso();
      db.sessions = db.sessions.filter((session) => session.userId !== userId);
    });
  }

  async ensureIdentity(userId, level = 8) {
    return this.store.mutate((db) => {
      const user = db.users.find((item) => item.id === userId);
      if (!user) throw new HttpError(404, '用户不存在');
      if (!user.teamSpeakIdentity) {
        const identity = generateIdentity(Number(level) || 8);
        user.teamSpeakIdentity = identity.toString();
        user.teamSpeakIdentityUid = getUidFromPublicKey(identity.publicKeyBase64());
        user.updatedAt = nowIso();
      }
      return { identity: user.teamSpeakIdentity, uid: user.teamSpeakIdentityUid };
    });
  }

  async regenerateIdentity(userId, level = 8) {
    return this.store.mutate((db) => {
      const user = db.users.find((item) => item.id === userId);
      if (!user) throw new HttpError(404, '用户不存在');
      const identity = generateIdentity(Number(level) || 8);
      user.teamSpeakIdentity = identity.toString();
      user.teamSpeakIdentityUid = getUidFromPublicKey(identity.publicKeyBase64());
      user.updatedAt = nowIso();
      return { user: publicUser(user), identity: user.teamSpeakIdentity, uid: user.teamSpeakIdentityUid };
    });
  }

  async importIdentity(userId, identityString) {
    const value = String(identityString || '').trim();
    if (!value) throw new HttpError(400, '身份字符串不能为空');
    let identity;
    try {
      identity = identityFromString(value);
    } catch {
      throw new HttpError(400, 'TeamSpeak 身份格式无效');
    }

    return this.store.mutate((db) => {
      const user = db.users.find((item) => item.id === userId);
      if (!user) throw new HttpError(404, '用户不存在');
      user.teamSpeakIdentity = value;
      user.teamSpeakIdentityUid = getUidFromPublicKey(identity.publicKeyBase64());
      user.updatedAt = nowIso();
      return { user: publicUser(user), uid: user.teamSpeakIdentityUid };
    });
  }

  async exportIdentity(userId) {
    return this.store.read((db) => {
      const user = db.users.find((item) => item.id === userId);
      if (!user) throw new HttpError(404, '用户不存在');
      if (!user.teamSpeakIdentity) throw new HttpError(404, '尚未生成 TeamSpeak 身份');
      return { identity: user.teamSpeakIdentity, uid: user.teamSpeakIdentityUid };
    });
  }

  async listUsers(adminUser) {
    this.requireAdmin(adminUser);
    return this.store.read((db) => db.users.map(publicUser));
  }

  async updateUser(adminUser, targetUserId, input) {
    this.requireAdmin(adminUser);
    return this.store.mutate((db) => {
      const user = db.users.find((item) => item.id === targetUserId);
      if (!user) throw new HttpError(404, '用户不存在');
      if (typeof input.disabled === 'boolean') user.disabled = input.disabled;
      if (input.role === 'admin' || input.role === 'user') user.role = input.role;
      user.updatedAt = nowIso();
      return publicUser(user);
    });
  }
}
