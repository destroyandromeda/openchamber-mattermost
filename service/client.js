function id(value) {
	if (typeof value !== 'string' || !/^[a-z0-9]{26}$/.test(value)) throw 400;
	return value;
}

export async function createClient(server, token, request = fetch) {
	if (typeof server !== 'string' || !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(server)) throw 400;
	const { origin } = new URL(server);
	if (typeof token !== 'string' || !/^[\w.-]{10,4096}$/.test(token)) throw 401;

	async function api(path, data, image = false, method = data ? 'POST' : 'GET') {
		const multipart = data instanceof FormData;
		const response = await request(`${origin}/api/v4${path}`, {
			method,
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
		return method === 'DELETE' ? null : response.json();
	}

	const me = await api('/users/me');
	const profiles = new Map();
	const statuses = new Map();
	function profile(user) {
		const name = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
		const result = {
			id: id(user.id), username: user.username, name: name || user.nickname || user.username,
			picture: user.last_picture_update || 0, self: user.id === me.id,
			status: statuses.get(user.id),
		};
		profiles.set(user.id, result);
		return result;
	}
	profile(me);
	const teams = (await api('/users/me/teams').catch((status) => {
		if (status === 401) throw 403;
		throw status;
	})).map(({ id, display_name, name }) => ({
		id, name: display_name, slug: name,
	}));

	async function resolve(users, presence = false) {
		const unique = [...new Set(users.filter(Boolean))];
		const missing = unique.filter((user) => !profiles.has(user));
		for (let index = 0; index < missing.length; index += 100) {
			const people = await api('/users/ids', missing.slice(index, index + 100));
			people.forEach(profile);
		}
		if (!presence) return;
		for (let index = 0; index < unique.length; index += 100) {
			const rows = await api('/users/status/ids', unique.slice(index, index + 100)).catch(() => []);
			for (const row of rows) {
				statuses.set(row.user_id, row.status);
				const person = profiles.get(row.user_id);
				if (person) person.status = row.status;
			}
		}
	}

	async function channels(team) {
		const path = `/users/me/teams/${id(team)}/channels`;
		const [list, members] = await Promise.all([api(path), api(`${path}/members`)]);
		const byChannel = new Map(members.map((m) => [m.channel_id, m]));
		const peer = (c) => c.name.split('__').find((user) => user !== me.id) || me.id;
		const active = list.filter((c) => !c.delete_at);
		await resolve(active.filter((c) => c.type === 'D').map(peer), true);

		return active.sort((a, b) => b.last_post_at - a.last_post_at).map((c) => {
			const member = byChannel.get(c.id);
			const person = c.type === 'D' ? profiles.get(peer(c)) : null;
			return {
				id: c.id,
				name: person?.name || c.display_name || 'Пользователь',
				person, private: c.type === 'P',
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
			author: profiles.get(p.user_id)?.username || 'Mattermost', text: p.message,
			person: profiles.get(p.user_id),
			reactions: (p.metadata?.reactions || []).map((reaction) => ({
				name: reaction.emoji_name, mine: reaction.user_id === me.id,
			})),
			needsReactions: !!p.has_reactions && !p.metadata?.reactions,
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
				return { username: me.username, person: profiles.get(me.id), teams, origin };
			case 'avatar':
				return api(`/users/${id(data.user)}/image`, undefined, true);
			case 'mentions': {
				if (typeof data.term !== 'string' || data.term.length > 64) throw 400;
				const query = new URLSearchParams({
					team_id: id(data.team), channel_id: id(data.channel), name: data.term, limit: '10',
				});
				let result;
				try {
					result = await api(`/users/autocomplete?${query}`);
				} catch (status) {
					if (![400, 403, 404].includes(status) || !data.term) throw status;
					result = { users: await api('/users/search', { term: data.term, team_id: data.team, limit: 10 }) };
				}
				const users = [...(result.in_channel || []), ...(result.out_of_channel || []), ...(result.users || [])];
				return [...new Map(users.map((user) => [user.id, user])).values()].slice(0, 10).map(profile);
			}
			case 'reactions': {
				const rows = await api(`/posts/${id(data.post)}/reactions`);
				return (rows || []).map((row) => ({ name: row.emoji_name, mine: row.user_id === me.id }));
			}
			case 'react': {
				const post = id(data.post);
				if (typeof data.name !== 'string' || !/^[a-zA-Z0-9_+-]{1,64}$/.test(data.name)) throw 400;
				if (data.remove === true) {
					await api(`/users/${me.id}/posts/${post}/reactions/${data.name}`, undefined, false, 'DELETE');
				} else {
					await api('/reactions', { user_id: me.id, post_id: post, emoji_name: data.name });
				}
				return null;
			}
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
				return users.map(profile);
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
