import fs from 'node:fs';
import crypto from 'node:crypto';

const PREFIX = 'enc:v1:';

export function createSecretBox(keyFile) {
  let key;
  try {
    key = fs.readFileSync(keyFile);
    if (key.length !== 32) throw new Error('bad key length');
  } catch {
    key = crypto.randomBytes(32);
    fs.writeFileSync(keyFile, key, { mode: 0o600 });
  }

  return {
    encrypt(plain) {
      if (plain == null || plain === '') return '';
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `${PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
    },
    decrypt(value) {
      if (!value) return '';
      if (!String(value).startsWith(PREFIX)) return String(value);
      try {
        const [ivB64, tagB64, dataB64] = String(value).slice(PREFIX.length).split(':');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
        decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
        return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64url')), decipher.final()]).toString('utf8');
      } catch {
        return '';
      }
    },
    isEncrypted(value) {
      return String(value || '').startsWith(PREFIX);
    },
  };
}
