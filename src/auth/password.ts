import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = (await scrypt(password, salt, 64)) as Buffer;
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, value] = stored.split(':');
  if (!salt || !value || value.length !== 128) return false;
  const expected = Buffer.from(value, 'hex');
  const actual = (await scrypt(password, Buffer.from(salt, 'hex'), expected.length)) as Buffer;
  return timingSafeEqual(expected, actual);
}
