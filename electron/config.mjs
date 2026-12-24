import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const defaults = { mode: '', folder: '', port: 8787, lan: true, host: null, extraBackup: '', keepAwake: true, firewallAsked: false };

export function openConfig(folder) {
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'config.json');
  let data = { ...defaults };
  if (existsSync(file)) {
    try { data = { ...defaults, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch { renameSync(file, file + '.broken-' + Date.now()); }
  }
  return {
    get: () => ({ ...data }),
    set(change) {
      data = { ...data, ...change };
      writeFileSync(file + '.part', JSON.stringify(data, null, 2));
      renameSync(file + '.part', file);
      return { ...data };
    }
  };
}
