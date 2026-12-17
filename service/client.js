function id(value) {
	if (typeof value !== 'string' || !/^[a-z0-9]{26}$/.test(value)) throw 400;
	return value;
}

export async function createClient(server, token, request = fetch) {
	if (typeof server !== 'string' || !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(server)) throw 400;
	const { origin } = new URL(server);
	if (typeof token !== 'string' || !/^[\w.-]{10,4096}$/.test(token)) throw 401;

	async function api(path, data) {
		const response = await request(`${origin}/api/v4${path}`, {
			method: data ? 'POST' : 'GET',
			headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
			body: JSON.stringify(data),
			redirect: 'error',
			signal: AbortSignal.timeout(12000),
		});
		if (!response.ok) throw response.status;
		return response.json();
	}

	const me = await api('/users/me');
	const names = new Map([[id(me.id), me.username]]);
	const teams = (await api('/users/me/teams')).map(({ id, display_name }) => ({
		id, name: display_name,
	}));

	async function resolve(users) {
		const missing = [...new Set(users)].filter((user) => user && !names.has(user));
		for (let index = 0; index < missing.length; index += 100) {
			const profiles = await api('/users/ids', missing.slice(index, index + 100));
			for (const profile of profiles) names.set(profile.id, profile.username);
		}
	}

	async function channels(team) {
		const path = `/users/me/teams/${id(team)}/channels`;
		const [list, members] = await Promise.all([api(path), api(`${path}/members`)]);
		const byChannel = new Map(members.map((m) => [m.channel_id, m]));
		const peer = (c) => c.name.split('__').find((user) => user !== me.id) || me.id;
		const active = list.filter((c) => !c.delete_at);
		await resolve(active.filter((c) => c.type === 'D').map(peer));

		return active.sort((a, b) => b.last_post_at - a.last_post_at).map((c) => {
			const member = byChannel.get(c.id);
			return {
				id: c.id,
				name: c.type === 'D' ? `@${names.get(peer(c)) || 'Пользователь'}` : c.display_name,
				direct: ['D', 'G'].includes(c.type),
				unread: Math.max(0, c.total_msg_count - (member?.msg_count ?? c.total_msg_count)),
				mentions: member?.mention_count || 0,
			};
		});
	}

	async function posts(data) {
		const channel = id(data.channel);
		const before = data.before ? `&before=${id(data.before)}` : '';
		const path = data.root ? `/posts/${id(data.root)}/thread`
			: `/channels/${channel}/posts?per_page=40${before}`;
		const result = await api(path);
		const list = Object.values(result.posts).filter((p) => !p.delete_at && p.channel_id === channel);
		await resolve(list.map((p) => p.user_id));
		return list.sort((a, b) => a.create_at - b.create_at).map((p) => ({
			id: p.id, root: p.root_id, count: p.reply_count, time: p.create_at,
			author: names.get(p.user_id) || 'Mattermost', text: p.message,
			files: p.file_ids?.length || 0,
		}));
	}

	return async (data) => {
		switch (data.action) {
			case 'login':
			case 'session':
				return { username: me.username, teams };
			case 'channels':
				return channels(data.team);
			case 'posts':
				return posts(data);
			case 'people': {
				if (typeof data.term !== 'string' || data.term.trim().length < 2) throw 400;
				const users = await api('/users/search', { term: data.term, limit: 15 });
				return users.map(({ id, username }) => ({ id, username }));
			}
			case 'direct': {
				const room = await api('/channels/direct', [me.id, id(data.user)]);
				return { id: room.id };
			}
			case 'view':
				await api('/channels/members/me/view', { channel_id: id(data.channel) });
				return null;
			case 'send': {
				if (typeof data.text !== 'string' || !data.text.trim() || data.text.length > 10000) throw 400;
				const post = await api('/posts', {
					channel_id: id(data.channel), message: data.text,
					root_id: data.root ? id(data.root) : '',
				});
				return { id: post.id };
			}
			default:
				throw 400;
		}
	};
}
