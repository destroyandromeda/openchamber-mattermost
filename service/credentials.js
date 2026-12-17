import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Only the encryption key lives in the service data directory.
export function credentials(directory = process.env.OPENCHAMBER_SERVICE_DATA_DIR) {
	const path = directory && join(directory, 'session.key');

	return {
		async seal(value) {
			if (!path) throw 503;
			const key = randomBytes(32);
			const iv = randomBytes(12);
			const cipher = createCipheriv('aes-256-gcm', key, iv);
			const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
			const temporary = `${path}.${randomBytes(8).toString('hex')}`;
			try {
				await writeFile(temporary, key, { mode: 0o600, flag: 'wx' });
				await rename(temporary, path);
			} finally {
				await rm(temporary, { force: true });
			}
			return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
		},
		async open(ticket) {
			if (!ticket) return null;
			if (!path) throw 503;
			let key;
			try {
				key = await readFile(path);
			} catch (error) {
				if (error.code === 'ENOENT') return null;
				throw 503;
			}
			try {
				const bytes = Buffer.from(ticket, 'base64url');
				const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
				decipher.setAuthTag(bytes.subarray(12, 28));
				return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
			} catch {
				return null;
			}
		},
		async remove() {
			if (path) await rm(path, { force: true });
		},
	};
}
