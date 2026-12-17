const emoji = {
	'+1': '👍', heart: '❤️', joy: '😂', tada: '🎉', eyes: '👀', fire: '🔥', white_check_mark: '✅',
	clap: '👏', pray: '🙏', rocket: '🚀', thinking: '🤔', smile: '😄', sob: '😭', '-1': '👎',
	ok_hand: '👌', raised_hands: '🙌', wave: '👋', grin: '😁', blush: '😊', sunglasses: '😎',
	thumbsup: '👍', thumbsdown: '👎', heavy_plus_sign: '➕', hundred: '💯', sparkle: '❇️',
};

export function reactions(post, call, notice) {
	const row = document.createElement('div');
	row.className = 'reactions';
	let busy = false;

	async function toggle(name) {
		if (busy) return;
		busy = true;
		const remove = post.reactions.some((entry) => entry.name === name && entry.mine);
		try {
			await call('react', { post: post.id, name, remove });
			if (remove) post.reactions = post.reactions.filter((entry) => entry.name !== name || !entry.mine);
			else post.reactions.push({ name, mine: true });
			render();
		} catch {
			notice('Не удалось изменить реакцию.');
		} finally {
			busy = false;
		}
	}

	function button(name, label) {
		const item = document.createElement('button');
		item.textContent = label;
		item.title = `:${name}:`;
		item.onclick = () => toggle(name);
		return item;
	}

	function render() {
		row.textContent = '';
		const groups = new Map();
		for (const reaction of post.reactions) {
			const group = groups.get(reaction.name) || { count: 0, mine: false };
			group.count++;
			if (reaction.mine) group.mine = true;
			groups.set(reaction.name, group);
		}
		for (const [name, group] of groups) {
			const item = button(name, `${Object.prototype.hasOwnProperty.call(emoji, name) ? emoji[name] : `:${name}:`} ${group.count}`);
			item.setAttribute('aria-pressed', String(group.mine));
			row.append(item);
		}
		const add = document.createElement('button');
		add.textContent = '☺＋';
		add.title = 'Добавить реакцию';
		add.setAttribute('aria-label', add.title);
		const picker = document.createElement('div');
		picker.className = 'emojiPicker';
		picker.hidden = true;
		add.onclick = () => {
			if (!picker.children.length) {
				for (const [name, symbol] of Object.entries(emoji).slice(0, 20)) picker.append(button(name, symbol));
			}
			picker.hidden = !picker.hidden;
			if (!picker.hidden) picker.scrollIntoView({ block: 'nearest' });
		};
		row.append(add, picker);
	}

	if (post.needsReactions) {
		call('reactions', { post: post.id }).then((items) => {
			post.reactions = items;
			post.needsReactions = false;
			render();
		}).catch(() => render());
	} else render();
	return row;
}
