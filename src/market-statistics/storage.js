import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

export function encodeJson(value) {
  return Buffer.from(JSON.stringify(value, null, 2) + '\n');
}

export async function writeImmutable(filename, bytes) {
  const temporary = filename + '.' + randomUUID() + '.tmp';
  const file = await fs.open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    // Publish complete bytes only, and never replace an existing record.
    await fs.link(temporary, filename);
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
}
