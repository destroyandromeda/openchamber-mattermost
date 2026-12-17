export function previews(host) {
	const viewer = document.getElementById('viewer');
	const full = document.getElementById('full');
	const caption = document.getElementById('caption');
	let version = 0;
	let previous;

	async function load(file, large) {
		const result = await host.serviceRequest({
			method: 'POST', path: '/mattermost', responseType: 'bytes',
			body: JSON.stringify({ action: 'preview', file: file.id, large }),
		});
		if (result.status !== 200 || !result.bytes?.length) throw new Error();
		const image = new Image();
		const url = URL.createObjectURL(new Blob([result.bytes]));
		try {
			image.alt = file.name;
			image.src = url;
			await image.decode();
			return image;
		} finally {
			URL.revokeObjectURL(url);
		}
	}

	function close() {
		version++;
		viewer.hidden = true;
		full.textContent = '';
		previous?.focus();
		previous = null;
	}

	viewer.onclick = (event) => {
		if (event.target === viewer || event.target.closest('#closeImage')) close();
	};
	document.addEventListener('keydown', (event) => {
		if (!viewer.hidden && event.key === 'Escape') close();
	});

	async function show(file, button) {
		const current = ++version;
		previous = button;
		viewer.hidden = false;
		document.getElementById('closeImage').focus();
		caption.textContent = `${file.name} · Загрузка…`;
		try {
			const large = await load(file, true);
			if (version !== current) return;
			full.textContent = '';
			full.append(large);
			caption.textContent = file.name;
		} catch {
			if (version === current) caption.textContent = `${file.name} · Увеличенный просмотр недоступен`;
		}
	}

	async function thumbnail(button) {
		const file = button.file;
		try {
			const image = await load(file, false);
			if (!button.isConnected) return;
			button.textContent = '';
			button.append(image);
			button.disabled = false;
			button.onclick = () => show(file, button);
		} catch {
			button.textContent = `${file.name} · Откройте в Mattermost`;
		}
	}

	const observer = typeof IntersectionObserver === 'function' && new IntersectionObserver((entries) => {
		for (const entry of entries) {
			if (!entry.isIntersecting) continue;
			observer.unobserve(entry.target);
			thumbnail(entry.target);
		}
	}, { rootMargin: '200px' });

	return {
		close,
		clear(container) {
			if (observer) container.querySelectorAll('.thumbnail').forEach((button) => observer.unobserve(button));
			container.textContent = '';
		},
		append(article, files) {
			const list = document.createElement('div');
			list.className = 'gallery';
			for (const file of files) {
				const button = document.createElement('button');
				button.disabled = true;
				button.textContent = file.name;
				button.title = file.name;
				list.append(button);
				if (!file.image) continue;
				button.file = file;
				button.className = 'thumbnail';
				if (observer) observer.observe(button);
				else thumbnail(button);
			}
			article.append(list);
		},
	};
}
