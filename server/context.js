import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createSecretBox } from './services/crypto.js';
import { createSettings } from './services/settings.js';
import { normalizeProfile } from './services/resume.js';

export function createContext(overrides = {}) {
  const config = loadConfig(overrides);
  const db = openDb(config.dbFile);
  const secretBox = createSecretBox(config.keyFile);
  const settings = createSettings({ db, secretBox });

  const ctx = {
    config,
    db,
    secretBox,
    settings,
    getProfile() {
      const raw = settings.get().profile;
      if (!raw) return null;
      try {
        return normalizeProfile(raw, raw);
      } catch {
        return raw;
      }
    },
    setProfile(profile) {
      settings.patch({ profile });
      return profile;
    },
    close() {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    },
  };
  return ctx;
}
