import fs from 'node:fs/promises';
import path from 'node:path';

function emptyDatabase() {
  return {
    version: 1,
    users: [],
    sessions: [],
    serverProfiles: [],
  };
}

export class JsonStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.db = null;
    this.pending = Promise.resolve();
  }

  async load() {
    if (this.db) return this.db;

    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const text = await fs.readFile(this.filePath, 'utf8');
      this.db = { ...emptyDatabase(), ...JSON.parse(text) };
      this.db.users ||= [];
      this.db.sessions ||= [];
      this.db.serverProfiles ||= [];
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.db = emptyDatabase();
      await this.save();
    }

    return this.db;
  }

  async save() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    await fs.writeFile(tmpPath, `${JSON.stringify(this.db, null, 2)}\n`, 'utf8');
    await fs.rename(tmpPath, this.filePath);
  }

  async read(fn) {
    await this.load();
    return fn(this.db);
  }

  async mutate(fn) {
    const run = async () => {
      await this.load();
      const result = await fn(this.db);
      await this.save();
      return result;
    };

    const task = this.pending.then(run, run);
    this.pending = task.catch(() => {});
    return task;
  }
}
