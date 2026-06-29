import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const ROOT_DIR = path.resolve(__dirname, '..');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'db.json');

export const APP_NAME = 'WebTeamSpeak';
export const PORT = Number(process.env.PORT || 5173);
export const COOKIE_NAME = 'wts_session';
export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14;
export const MAX_JSON_BYTES = 1024 * 1024;
export const MAX_CHAT_LENGTH = 2048;
export const SECURE_COOKIES = process.env.SECURE_COOKIES === '1';

export const COLOCATED_TEAMSPEAK = process.env.COLOCATED_TEAMSPEAK === '1';
export const COLOCATED_TEAMSPEAK_HOST = process.env.COLOCATED_TEAMSPEAK_HOST || '127.0.0.1';
export const COLOCATED_TEAMSPEAK_PORT = Number(process.env.COLOCATED_TEAMSPEAK_PORT || 9987);
export const COLOCATED_FORCE_HOST = process.env.COLOCATED_FORCE_HOST === '1';
export const COLOCATED_HIDE_HOST_FIELD = process.env.COLOCATED_HIDE_HOST_FIELD === '1';
export const COLOCATED_DEFAULT_SERVER_NAME = process.env.COLOCATED_DEFAULT_SERVER_NAME || 'Local TeamSpeak';

export const PUBLIC_APP_CONFIG = Object.freeze({
  colocated: {
    enabled: COLOCATED_TEAMSPEAK,
    host: COLOCATED_TEAMSPEAK_HOST,
    port: COLOCATED_TEAMSPEAK_PORT,
    forceHost: COLOCATED_FORCE_HOST,
    hideHostField: COLOCATED_HIDE_HOST_FIELD,
    defaultServerName: COLOCATED_DEFAULT_SERVER_NAME,
  },
});
