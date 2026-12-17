export function mentions(input, search, faces) {
	const list = document.getElementById('mentions');
	let timer;
	let revision = 0;
	let selected = 0;
	let matches = [];

	function close() {
		clearTimeout(timer);
		revision++;
		matches = [];
		list.hidden = true;
		faces.release(list);
		list.textContent = '';
		input.removeAttribute('aria-activedescendant');
	}

	function token() {
		if (input.selectionStart !== input.selectionEnd) return null;
		return input.value.slice(0, input.selectionStart).match(/(?:^|[\s([{])@([^\s@,;:!?()[\]{}]{0,64})$/);
	}

	function choose(person) {
		const match = token();
		if (!match) return close();
		const end = input.selectionStart;
		const suffix = /^\s/.test(input.value.slice(end)) ? '' : ' ';
		input.setRangeText(`@${person.username}${suffix}`, end - match[1].length - 1, end, 'end');
		close();
		input.focus();
	}

	function highlight(index) {
		selected = (index + matches.length) % matches.length;
		Array.from(list.children).forEach((button, i) => button.setAttribute('aria-selected', String(i === selected)));
		const target = list.children[selected];
		input.setAttribute('aria-activedescendant', target.id);
		target.scrollIntoView({ block: 'nearest' });
	}

	function update() {
		close();
		const match = token();
		if (!match) return;
		const current = revision;
		timer = setTimeout(async () => {
			try {
				const people = await search(match[1]);
				if (current !== revision || !people.length || token()?.[1] !== match[1]) return;
				matches = people;
				people.forEach((person, index) => {
					const button = document.createElement('button');
					button.id = `mention-${index}`;
					button.setAttribute('role', 'option');
					button.tabIndex = -1;
					const name = document.createElement('strong');
					name.textContent = person.name;
					const login = document.createElement('span');
					login.textContent = `@${person.username}`;
					button.append(faces.avatar(person), name, login);
					button.onmousedown = (event) => event.preventDefault();
					button.onclick = () => choose(person);
					list.append(button);
				});
				list.hidden = false;
				highlight(0);
			} catch {
				if (current === revision) close();
			}
		}, 160);
	}

	input.addEventListener('input', update);
	input.addEventListener('click', update);
	input.addEventListener('blur', close);
	function handleKey(event) {
		if (event.isComposing) return false;
		if (event.key === 'Escape') {
			close();
			return true;
		}
		if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
			close();
			return false;
		}
		if (!matches.length) return false;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			highlight(selected + (event.key === 'ArrowDown' ? 1 : -1));
		} else if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
			choose(matches[selected]);
		} else return false;
		event.preventDefault();
		return true;
	}
	return { close, handleKey };
}
