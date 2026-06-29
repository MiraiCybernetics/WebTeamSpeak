export class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
  }
}

export function assertHttp(condition, statusCode, message) {
  if (!condition) throw new HttpError(statusCode, message);
}
