import fs from 'node:fs/promises';
import path from 'node:path';
import { COOKIE_NAME, MAX_JSON_BYTES, PUBLIC_DIR, SECURE_COOKIES } from '../config.js';
import { HttpError } from './errors.js';

export async function readJson(request) {
  let body = '';

  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_JSON_BYTES) throw new HttpError(413, '请求体过大');
  }

  if (!body) return {};
  try {
    return JSON.parse(body);
  } catch {
    throw new HttpError(400, 'JSON 格式无效');
  }
}

export function sendJson(response, statusCode, payload, headers = {}) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(payload));
}

export function parseCookies(request) {
  const raw = request.headers.cookie || '';
  const cookies = new Map();

  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!key) continue;
    cookies.set(key, decodeURIComponent(value));
  }

  return cookies;
}

export function sessionCookie(token) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=1209600',
  ];
  if (SECURE_COOKIES) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie() {
  const parts = [
    `${COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (SECURE_COOKIES) parts.push('Secure');
  return parts.join('; ');
}

export async function serveStatic(response, pathname) {
  let normalizedPath;
  try {
    normalizedPath = pathname === '/' ? '/index.html' : decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, 'URL 编码无效');
  }

  const requestedPath = path.resolve(PUBLIC_DIR, `.${normalizedPath}`);
  const relativePath = path.relative(PUBLIC_DIR, requestedPath);
  if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) throw new HttpError(403, '禁止访问');

  let file;
  try {
    file = await fs.readFile(requestedPath);
  } catch {
    throw new HttpError(404, '文件不存在');
  }

  const extension = path.extname(requestedPath).toLowerCase();
  const contentTypes = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
  };

  response.writeHead(200, {
    'Content-Type': contentTypes[extension] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  response.end(file);
}

export function getSessionToken(request) {
  return parseCookies(request).get(COOKIE_NAME) || null;
}

export function getPathParts(url) {
  return url.pathname.split('/').filter(Boolean);
}
