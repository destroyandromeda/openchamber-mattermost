export function attachments(host, current, notice) {
	const drafts = new Map();
	const picker = document.getElementById('picker');
	const list = document.getElementById('attachments');
	const attach = document.getElementById('attach');

	function render() {
		list.textContent = '';
		for (const item of drafts.get(current()) || []) {
			const button = document.createElement('button');
			const { name, size } = item.file;
			button.textContent = `${name} · ${Math.ceil(size / 1024)} КБ  ×`;
			button.title = `Убрать ${name}`;
			button.disabled = item.busy;
			button.onclick = () => {
				const key = current();
				drafts.set(key, drafts.get(key).filter((entry) => entry !== item));
				render();
			};
			list.append(button);
		}
	}

	function add(files) {
		const key = current();
		const items = drafts.get(key) || [];
		if (!key || !files.length) return;
		if (items.length + files.length > 10) return notice('До 10 файлов в одном сообщении.');
		if (files.some((file) => !file.size || file.size > 50 * 1024 ** 2)) {
			return notice('Выберите непустые файлы до 50 МБ каждый.');
		}
		drafts.set(key, items.concat(files.map((file) => ({ file }))));
		render();
	}

	attach.onclick = () => picker.click();
	picker.onchange = () => {
		add(Array.from(picker.files));
		picker.value = '';
	};
	document.addEventListener('paste', (event) => {
		if (!current() || !event.clipboardData || event.target.closest?.('input')) return;
		const files = Array.from(event.clipboardData.files);
		if (!files.length) {
			for (const item of event.clipboardData.items) {
				const file = item.kind === 'file' && item.getAsFile();
				if (file) files.push(file);
			}
		}
		if (!files.length) return;
		event.preventDefault();
		add(files);
	});

	async function upload(channel, item) {
		if (item.id) return item.id;
		const { file } = item;
		const header = JSON.stringify({ channel, name: file.name, type: file.type });
		const bytes = new Uint8Array(await new Blob([header, '\n', file]).arrayBuffer());
		const result = await host.serviceRequest({ method: 'POST', path: '/upload', bytes });
		if (result.status !== 200) throw result.status;
		item.id = JSON.parse(result.body).id;
		return item.id;
	}

	return {
		render,
		clear: () => {
			drafts.clear();
			render();
		},
		selected: () => (drafts.get(current()) || []).slice(),
		async send(key, channel, items, publish) {
			items.forEach((item) => { item.busy = true; });
			render();
			try {
				const ids = [];
				for (const item of items) {
					if (!drafts.get(key)?.includes(item)) return;
					ids.push(await upload(channel, item));
				}
				if (items.length && !drafts.get(key)?.includes(items[0])) return;
				await publish(ids);
				const remaining = (drafts.get(key) || []).filter((item) => !items.includes(item));
				if (remaining.length) drafts.set(key, remaining);
				else drafts.delete(key);
			} finally {
				items.forEach((item) => { item.busy = false; });
				render();
			}
		},
	};
}
