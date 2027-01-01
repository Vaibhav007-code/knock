export const DEFAULT_SETTINGS = {
  ai: {
    provider: 'local',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'llama3.2',
    apiKey: '',
  },
  email: {
    connected: false,
    email: '',
    appPassword: '',
    fromName: '',
    smtpHost: 'smtp.gmail.com',
    smtpPort: 465,
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    lastVerifiedAt: null,
    lastPollAt: null,
  },
  sending: {
    accountDailyCap: 40,
  },
  watchlist: [],
  profile: null,
  workspace: {
    activeCampaignId: null,
  },
  automation: {
    lastTickAt: null,
    lastPollAt: null,
  },
};

const SECRET_PATHS = [
  ['ai', 'apiKey'],
  ['email', 'appPassword'],
];

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function mergeDeep(base, extra) {
  const out = clone(base);
  if (!extra || typeof extra !== 'object') return out;
  for (const [key, value] of Object.entries(extra)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) {
      out[key] = mergeDeep(out[key], value);
    } else if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

export function createSettings({ db, secretBox }) {
  function readRaw() {
    const rows = db.prepare('SELECT key, value FROM settings').all();
    const data = {};
    for (const row of rows) {
      try {
        data[row.key] = JSON.parse(row.value);
      } catch {
        data[row.key] = row.value;
      }
    }
    return mergeDeep(DEFAULT_SETTINGS, data);
  }

  function writeRaw(value) {
    const stmt = db.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    for (const [key, val] of Object.entries(value)) {
      stmt.run(key, JSON.stringify(val));
    }
  }

  return {
    get() {
      return readRaw();
    },
    getPublic() {
      const value = readRaw();
      const copy = clone(value);
      copy.ai.apiKey = '';
      copy.ai.hasApiKey = Boolean(value.ai.apiKey);
      copy.email.hasPassword = Boolean(value.email.appPassword);
      copy.email.appPassword = '';
      copy.email.connected = Boolean(value.email.connected && value.email.email && value.email.appPassword);
      return copy;
    },
    getSecret(path) {
      const value = readRaw();
      let cursor = value;
      for (const part of path) cursor = cursor?.[part];
      return secretBox.decrypt(cursor || '');
    },
    getEmailAccount() {
      const value = readRaw();
      const email = value.email || {};
      if (!email.email || !email.appPassword) return null;
      return {
        email: email.email,
        appPassword: secretBox.decrypt(email.appPassword),
        fromName: email.fromName || '',
        smtpHost: email.smtpHost || 'smtp.gmail.com',
        smtpPort: Number(email.smtpPort) || 465,
        imapHost: email.imapHost || 'imap.gmail.com',
        imapPort: Number(email.imapPort) || 993,
        connected: Boolean(email.connected),
      };
    },
    getAiConfig() {
      const value = readRaw();
      const ai = value.ai || {};
      return {
        provider: ai.provider || 'local',
        baseUrl: ai.baseUrl || '',
        model: ai.model || '',
        apiKey: secretBox.decrypt(ai.apiKey || ''),
      };
    },
    patch(patch) {
      const current = readRaw();
      for (const [key, value] of Object.entries(patch || {})) {
        if (value === undefined) continue;
        if (key === 'ai' && value && typeof value === 'object') {
          current.ai = { ...current.ai, ...value };
          if (value.apiKey !== undefined) {
            current.ai.apiKey = value.apiKey === '' ? '' : secretBox.encrypt(value.apiKey);
          }
        } else if (key === 'email' && value && typeof value === 'object') {
          current.email = { ...current.email, ...value };
          if (value.appPassword !== undefined) {
            current.email.appPassword = value.appPassword === '' ? '' : secretBox.encrypt(value.appPassword);
          }
        } else if (key === 'sending' && value && typeof value === 'object') {
          current.sending = { ...current.sending, ...value };
        } else if (key === 'workspace' && value && typeof value === 'object') {
          current.workspace = { ...current.workspace, ...value };
        } else if (key === 'automation' && value && typeof value === 'object') {
          current.automation = { ...current.automation, ...value };
        } else if (key === 'profile') {
          current.profile = value;
        } else {
          current[key] = value;
        }
      }
      // Only persist known sections so arbitrary request keys cannot pollute storage.
      const toStore = {
        ai: current.ai,
        email: current.email,
        sending: current.sending,
        watchlist: current.watchlist,
        profile: current.profile,
        workspace: current.workspace,
        automation: current.automation,
      };
      writeRaw(toStore);
      return this.getPublic();
    },
    resetAll() {
      db.exec('DELETE FROM settings');
    },
  };
}

export function assertPublicSettings(settings) {
  // Defensive helper for tests / debugging.
  const pub = settings.getPublic();
  const serialized = JSON.stringify(pub);
  for (const secret of ['appPassword', 'apiKey']) {
    if (serialized.includes(`"${secret}":"`) && !serialized.includes(`"${secret}":""`)) {
      throw new Error(`Secret leaked in public settings: ${secret}`);
    }
  }
  return pub;
}

export { SECRET_PATHS };
