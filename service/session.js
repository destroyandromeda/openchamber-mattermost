import { createClient } from './client.js';
import { credentials } from './credentials.js';

export function createSession(store = credentials(), connect = createClient) {
	let active;
	let pending = Promise.resolve();

	function exclusive(operation) {
		const task = pending.then(operation);
		pending = task.catch(() => {});
		return task;
	}

	async function restore(data) {
		if (active) return active;
		if (data.action !== 'session') throw 428;
		const saved = await store.open(data.ticket);
		if (!saved) throw 401;
		try {
			const client = await connect(saved.server, saved.token);
			active = { client };
			return active;
		} catch (status) {
			if (status === 401) await store.remove();
			throw status;
		}
	}

	async function login(data) {
		const client = await connect(data.server, data.token);
		const account = await client({ action: 'session' });
		const ticket = await store.seal({ server: account.origin, token: data.token });
		active = { client };
		return { ...account, ticket };
	}

	return async (data) => {
		if (data.action === 'logout') {
			return exclusive(async () => {
				await store.remove();
				active = null;
				return null;
			});
		}
		if (data.action === 'login') return exclusive(() => login(data));
		const session = await exclusive(() => restore(data));
		try {
			return await session.client(data);
		} catch (status) {
			if (status !== 401) throw status;
			return exclusive(async () => {
				if (active !== session) throw 409;
				try {
					await session.client({ action: 'verify' });
				} catch (check) {
					if (check === 401) {
						await store.remove();
						active = null;
					}
					throw check;
				}
				throw 403;
			});
		}
	};
}
