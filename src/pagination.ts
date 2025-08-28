export const idPattern = /^[0-9a-f]{24}$/i;

export function parseCursor(value: string): { createdAt: Date; id: string } | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    const cursor = parsed as { createdAt?: unknown; id?: unknown };
    if (typeof cursor.createdAt !== 'string' || typeof cursor.id !== 'string' || !idPattern.test(cursor.id)) return null;
    const createdAt = new Date(cursor.createdAt);
    return !Number.isNaN(createdAt.getTime()) && createdAt.toISOString() === cursor.createdAt
      ? { createdAt, id: cursor.id.toLowerCase() } : null;
  } catch { return null; }
}
