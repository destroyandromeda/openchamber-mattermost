const labels = { online: 'В сети', away: 'Отошёл', dnd: 'Не беспокоить', offline: 'Не в сети' };

export function avatars(host) {
	const cache = new Map();
	const waiting = new Set();
	let loading = 0;

	async function load(element) {
		const person = element.person;
		const key = `${person.id}:${person.picture}`;
		if (!cache.has(key)) {
			if (cache.size >= 100) cache.delete(cache.keys().next().value);
			cache.set(key, host.serviceRequest({
				method: 'POST', path: '/mattermost', responseType: 'bytes',
				body: JSON.stringify({ action: 'avatar', user: person.id }),
			}).then((result) => {
				if (result.status !== 200 || !result.bytes?.length) return null;
				return new Blob([result.bytes]);
			}).catch(() => null));
		}
		const blob = await cache.get(key);
		if (!blob || !element.isConnected) return;
		const photo = new Image();
		photo.alt = '';
		const url = URL.createObjectURL(blob);
		try {
			photo.src = url;
			await photo.decode();
			element.textContent = '';
			element.append(photo);
		} catch {
			cache.delete(key);
		} finally {
			URL.revokeObjectURL(url);
		}
	}

	function pump() {
		for (const element of waiting) {
			if (loading >= 4) return;
			waiting.delete(element);
			if (!element.isConnected) continue;
			loading++;
			load(element).finally(() => {
				loading--;
				pump();
			});
		}
	}

	const observer = typeof IntersectionObserver === 'function' && new IntersectionObserver((entries) => {
		for (const entry of entries) {
			if (!entry.isIntersecting) continue;
			observer.unobserve(entry.target);
			waiting.add(entry.target);
		}
		pump();
	});

	function avatar(person) {
		const element = document.createElement('i');
		element.className = 'avatar';
		element.person = person;
		element.textContent = person.name.split(/\s+/).slice(0, 2).map((word) => word[0]).join('').toUpperCase();
		element.title = `@${person.username}`;
		if (labels[person.status]) {
			element.dataset.status = person.status;
			element.title += ` · ${labels[person.status]}`;
		}
		if (observer) observer.observe(element);
		else {
			waiting.add(element);
			queueMicrotask(pump);
		}
		return element;
	}

	function release(container) {
		for (const element of container.querySelectorAll('.avatar')) {
			if (observer) observer.unobserve(element);
			waiting.delete(element);
		}
	}

	return { avatar, release, reset: () => cache.clear() };
}
