function id(value) {
	if (typeof value !== 'string' || !/^[a-z0-9]{26}$/.test(value)) throw 400;
	return value;
}

export async function createClient(server, token, request = fetch) {
	if (typeof server !== 'string' || !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(server)) throw 400;
	const { origin } = new URL(server);
	if (typeof token !== 'string' || !/^[\w.-]{10,4096}$/.test(token)) throw 401;

	async function api(path, data, image = false) {
		const multipart = data instanceof FormData;
		const response = await request(`${origin}/api/v4${path}`, {
			method: data ? 'POST' : 'GET',
			headers: {
				Authorization: `Bearer ${token}`,
				...(!multipart && { 'Content-Type': 'application/json' }),
			},
			body: multipart ? data : JSON.stringify(data),
			redirect: 'error',
			signal: AbortSignal.timeout(12000),
		});
		if (response.status === 401) {
			if (path !== '/users/me') throw 401;
			const failure = await response.json().catch(() => null);
			if (failure?.status_code === 401 && failure.id) throw 401;
			throw 502;
		}
		if (!response.ok) throw response.status;
		if (image) {
			if (!/^image\/(png|jpeg|gif|webp|avif|bmp)(;|$)/i.test(response.headers.get('content-type') || '')) throw 415;
			const chunks = [];
			let size = 0;
			for await (const chunk of response.body) {
				size += chunk.length;
				if (size > 12 * 1024 ** 2) throw 413;
				chunks.push(chunk);
			}
			return Buffer.concat(chunks);
		}
		return response.json();
	}

	const me = await api('/users/me');
	const names = new Map([[id(me.id), me.username]]);
	const teams = (await api('/users/me/teams').catch((status) => {
		if (status === 401) throw 403;
		throw status;
	})).map(({ id, display_name, name }) => ({
		id, name: display_name, slug: name,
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
			: `/channels/${channel}/posts?per_page=40&collapsedThreads=true&collapsedThreadsExtended=true${before}`;
		const result = await api(path);
		const ordered = result.order || Object.keys(result.posts);
		const replies = new Map();
		for (const post of Object.values(result.posts)) {
			if (post.root_id && !post.delete_at && post.channel_id === channel) {
				replies.set(post.root_id, (replies.get(post.root_id) || 0) + 1);
			}
		}
		const list = (data.root ? Object.values(result.posts) : ordered.map((key) => result.posts[key]))
			.filter((p) => p && !p.delete_at && p.channel_id === channel)
			.filter((p) => data.root ? p.id === data.root || p.root_id === data.root : !p.root_id);
		await resolve(list.map((p) => p.user_id));
		const items = list.sort((a, b) => a.create_at - b.create_at).map((p) => ({
			id: p.id, root: p.root_id, count: Math.max(p.reply_count || 0, replies.get(p.id) || 0), time: p.create_at,
			author: names.get(p.user_id) || 'Mattermost', text: p.message,
			files: p.file_ids?.length || p.metadata?.files?.length || 0,
			attachments: (p.file_ids?.length ? p.file_ids : (p.metadata?.files || []).map((file) => file.id))
				.map((key) => {
					const file = p.metadata?.files?.find((entry) => entry.id === key);
					return {
						id: key, name: file?.name || 'Вложение',
						image: !file?.mime_type || file.mime_type.startsWith('image/') || file.has_preview_image,
					};
				}),
		}));
		const beforeId = !data.root && (ordered.length >= 40 || result.prev_post_id)
			? ordered[ordered.length - 1] : '';
		return { items, before: beforeId || '' };
	}

	return async (data) => {
		switch (data.action) {
			case 'verify':
				await api('/users/me');
				return null;
			case 'login':
			case 'session':
				return { username: me.username, teams, origin };
			case 'channels':
				return channels(data.team);
			case 'posts':
				return posts(data);
			case 'preview': {
				const path = `/files/${id(data.file)}`;
				try {
					return await api(`${path}/${data.large ? 'preview' : 'thumbnail'}`, undefined, true);
				} catch (status) {
					if (![400, 404, 415, 501].includes(status)) throw status;
					const info = await api(`${path}/info`);
					if (!info.mime_type?.startsWith('image/') || info.size > 12 * 1024 ** 2) throw 415;
					return api(path, undefined, true);
				}
			}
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
			case 'upload': {
				if (!(data.bytes instanceof Uint8Array) || !data.bytes.length || data.bytes.length > 50 * 1024 ** 2) throw 413;
				if (typeof data.name !== 'string' || !data.name || /[\\/\r\n\0]/.test(data.name)) throw 400;
				const form = new FormData();
				form.append('channel_id', id(data.channel));
				form.append('files', new Blob([data.bytes], { type: data.type }), data.name);
				const result = await api('/files', form);
				return { id: id(result.file_infos[0].id) };
			}
			case 'send': {
				const files = data.files || [];
				if (!Array.isArray(files) || files.length > 10) throw 400;
				if (typeof data.text !== 'string' || (!data.text.trim() && !files.length) || data.text.length > 10000) throw 400;
				const post = await api('/posts', {
					channel_id: id(data.channel), message: data.text,
					root_id: data.root ? id(data.root) : '',
					...(files.length && { file_ids: files.map(id) }),
				});
				return { id: post.id };
			}
			default:
				throw 400;
		}
	};
}
