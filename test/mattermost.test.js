import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { build } from 'esbuild';
import { decodeUpload } from '../service/upload.js';
import { packageManifestSchema } from '@openchamber/sdk/schemas';
import { createClient } from '../service/client.js';

const server = 'https://chat.example.com';
const user = 'u'.repeat(26);
const team = 't'.repeat(26);
const channel = 'c'.repeat(26);
const direct = 'd'.repeat(26);
const peer = 'p'.repeat(26);
const root = 'r'.repeat(26);
const fileId = 'f'.repeat(26);
const reply = 'a'.repeat(26);
const sent = [];
const changes = [];
const alex = { id: peer, username: 'alex', first_name: 'Алексей', last_name: 'Примеров' };

async function mock(url, options) {
	assert.equal(new URL(url).origin, server);
	assert.equal(options.redirect, 'error');
	const path = new URL(url).pathname.slice('/api/v4'.length);
	const post = { id: root, channel_id: channel, user_id: peer, message: '<b>Вопрос</b>', create_at: 1 };
	const response = { ...post, id: reply, root_id: root, message: 'Ответ в ветке', create_at: 2 };
	post.file_ids = [fileId];
	post.metadata = { reactions: [{ user_id: peer, emoji_name: 'heart' }] };
	if (path === `/users/${peer}/image` || path === `/files/${fileId}/thumbnail` || path === `/files/${fileId}/preview`) {
		const icon = new URL('./lib/server/chromium/appIcon.png', import.meta.resolve('playwright-core'));
		return new Response(await readFile(icon), {
			headers: { 'content-type': 'image/png' },
		});
	}
	if (path === '/files') {
		assert.equal(options.body.get('channel_id'), channel);
		const file = options.body.get('files');
		assert.equal(file.name, 'README.md');
		assert.deepEqual(Buffer.from(await file.arrayBuffer()), await readFile('README.md'));
		return Response.json({ file_infos: [{ id: fileId }] });
	}
	const routes = {
		'/users/me': { id: user, username: 'me' },
		'/users/me/teams': [{ id: team, display_name: 'Team', name: 'example' }],
		[`/users/me/teams/${team}/channels`]: [
			{ id: channel, type: 'O', display_name: 'Проект', total_msg_count: 0 },
			{ id: direct, type: 'D', name: `${user}__${peer}`, total_msg_count: 0 },
		],
		[`/users/me/teams/${team}/channels/members`]: [],
		'/users/ids': [alex],
		'/users/search': [alex],
		'/users/status/ids': [{ user_id: peer, status: 'online' }],
		'/users/autocomplete': { in_channel: [alex], out_of_channel: [] },
		'/reactions': { status: 'OK' },
		[`/users/${user}/posts/${root}/reactions/heart`]: { status: 'OK' },
		'/channels/direct': { id: direct },
		[`/channels/${channel}/posts`]: { order: [reply, root], posts: { [root]: post, [reply]: response } },
		[`/channels/${direct}/posts`]: { posts: {} },
		[`/posts/${root}/thread`]: { posts: { [root]: post, [reply]: response } },
		'/posts': { id: 'new' },
	};
	if (path === '/posts') sent.push(JSON.parse(options.body));
	if (path === '/reactions') changes.push(JSON.parse(options.body));
	if (options.method === 'DELETE') changes.push(path);
	if (path === '/users/autocomplete') {
		assert.equal(new URL(url).searchParams.get('channel_id'), channel);
		assert.equal(new URL(url).searchParams.get('name'), 'al');
	}
	assert.ok(routes[path], path);
	return Response.json(routes[path]);
}

test('SDK manifest and API boundaries', async () => {
	packageManifestSchema.parse(JSON.parse(await readFile('package.json', 'utf8')));
	for (const invalid of ['http://chat.example.com', `${server}/api`, 'https://user' + '@chat.example.com', `${server}?q=1`]) {
		await assert.rejects(createClient(invalid, 'test-fixture', mock), (status) => status === 400);
	}
	const client = await createClient(server, 'test-fixture', mock);
	await assert.rejects(client({ action: 'posts', channel: '../users' }), (status) => status === 400);
	await assert.rejects(client({ action: 'send', channel, text: '  ' }), (status) => status === 400);
});

test('panel → client → mock Mattermost: thread, compose, drafts, DM', async (t) => {
	const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
	t.after(() => browser.close());
	const host = await browser.newPage({ viewport: { width: 360, height: 640 } });
	host.setDefaultTimeout(3000);
	const client = await createClient(server, 'test-fixture', mock);
	const prompts = [];
	const chips = [];
	const links = [];
	await host.exposeFunction('attach', (value) => chips.push(value));
	await host.exposeFunction('linkSession', (value) => links.push(value));
	await host.exposeFunction('request', async ({ path, body, bytes }) => {
		const data = path === '/upload' ? decodeUpload(Buffer.from(bytes)) : JSON.parse(body);
		if (data.action === 'session' && data.ticket !== 'test-ticket') return { status: 401 };
		if (['preview', 'avatar'].includes(data.action)) return { status: 200, bytes: Array.from(await client(data)) };
		if (data.action === 'login') {
			assert.equal(data.server, server);
			return { status: 200, body: JSON.stringify({ ...await client(data), ticket: 'test-ticket' }) };
		}
		return { status: 200, body: JSON.stringify(await client(data)) };
	});
	await host.exposeFunction('compose', (value) => prompts.push(value));
	await host.setContent('<iframe sandbox="allow-scripts" width="360" height="640"></iframe>');
	const page = host.frames()[1];
	const html = await readFile('panel/index.html', 'utf8');
	await page.setContent(html.replace('<script src="main.js"></script>', ''));
	await page.addStyleTag({ path: 'panel/style.css' });
	const bundle = await build({
		entryPoints: ['src/panel.js'], bundle: true, write: false, globalName: 'panel',
	});
	await page.addScriptTag({ content: `${bundle.outputFiles[0].text}
		panel.mount({
			storage: { get: async () => undefined, set: async (key, ticket) => { if (key === 'mattermost-session-v1') window.saved = ticket; } },
			serviceRequest: async data => {
				const result = await window.request({...data, bytes: data.bytes && Array.from(data.bytes)});
				if (result.bytes) result.bytes = new Uint8Array(result.bytes);
				return result;
			},
			compose: window.compose, setBadge: async () => {}, attach: window.attach,
			onSession: () => {}, onItem: handler => { window.reopen = handler; }, sessionLink: window.linkSession,
			listProjects: async () => ({ projects: [{ id: 'project', directory: '/project' }] }),
			listSessions: async () => ({ sessions: [{ id: 'chat', title: 'Chat' }, { id: 'other', title: 'Other' }] })
		}, { surface: 'page', directory: '/project', session: { id: 'chat', title: 'Chat' } });` });
	await page.fill('#server', server);
	await page.fill('#token', 'test-fixture');
	await page.getByText('Подключиться').click();
	await page.locator('#rooms .avatar[data-status="online"] img').waitFor();
	await page.locator('#rooms').getByText(`${alex.first_name} ${alex.last_name}`).waitFor();
	await page.getByText('# Проект').click();
	assert.equal(await page.evaluate(() => window.saved === 'test-ticket'), true);
	await page.getByText('<b>Вопрос</b>').waitFor();
	assert.equal(await page.locator('#feed article').count(), 1);
	await page.locator('#feed .avatar img').waitFor();
	await page.locator('#feed').getByText(`${alex.first_name} ${alex.last_name}`).waitFor();
	await page.click('#feed [aria-label="Добавить реакцию"]');
	await page.click('#feed .emojiPicker [title=":heart:"]');
	await page.locator('#feed .reactions [aria-pressed="true"]').getByText('❤️ 2').click();
	await page.locator('#feed .reactions [aria-pressed="false"]').getByText('❤️ 1').waitFor();
	assert.deepEqual(changes, [
		{ user_id: user, post_id: root, emoji_name: 'heart' },
		`/users/${user}/posts/${root}/reactions/heart`,
	]);
	await page.fill('#message', 'Привет @al');
	await page.locator('#mentions [role="option"]').waitFor();
	await page.press('#message', 'Enter');
	assert.equal(await page.inputValue('#message'), 'Привет @alex ');
	assert.equal(sent.length, 0);
	await page.click('#feed .thumbnail:enabled');
	await page.locator('#full img').waitFor();
	assert.ok(await page.locator('#full img').evaluate((image) => image.naturalWidth > 0));
	await page.press('#closeImage', 'Escape');
	await page.locator('#viewer').waitFor({ state: 'hidden' });
	assert.equal(await page.locator('#feed').getByText('Ответ в ветке').count(), 0);
	await page.click('#feed .linkPost');
	await page.click('#toDraft');
	await page.locator('#target').waitFor({ state: 'hidden' });
	assert.equal(chips[0].url, `${server}/example/pl/${root}`);
	assert.doesNotMatch(chips[0].text, /Ответ в ветке/);
	await page.fill('textarea', 'черновик');
	await page.setInputFiles('#picker', 'LICENSE.zod');
	await page.getByText('↳ Ответы · 1').click();
	await page.locator('#replies').getByText('Ответ в ветке').waitFor();
	await page.locator('#replies .thumbnail').scrollIntoViewIfNeeded();
	await page.locator('#replies .thumbnail img').waitFor();
	await page.fill('#message', '@al');
	await page.click('#mentions button');
	assert.equal(await page.inputValue('#message'), '@alex ');
	await page.fill('#message', '');
	await page.click('#attachThread');
	await page.selectOption('#sessions', 'other');
	await page.click('#link');
	await page.locator('#target').waitFor({ state: 'hidden' });
	assert.equal(links[0].sessionId, 'other');
	assert.match(links[0].text, /Вопрос[\s\S]+Ответ в ветке/);
	assert.notEqual(links[0].id, chips[0].id);
	await page.locator('#replies .linkPost').last().click();
	await page.click('#toDraft');
	await page.locator('#target').waitFor({ state: 'hidden' });
	assert.equal(chips[1].url, `${server}/example/pl/${reply}`);
	assert.doesNotMatch(chips[1].text, /Вопрос/);
	assert.equal(await page.locator('#attachments button').count(), 0);
	assert.equal(await page.locator('#feed').isVisible(), false);
	await host.locator('iframe').evaluate((frame) => { frame.width = '1150'; });
	await page.locator('#feed .selected').waitFor();
	assert.equal(await page.locator('#discussion textarea').isVisible(), true);
	await host.locator('iframe').evaluate((frame) => { frame.width = '360'; });
	await page.click('#agent');
	await page.getByText('Тред добавлен', { exact: false }).waitFor();
	assert.equal(prompts[0].mode, 'append');
	assert.match(prompts[0].text, /Вопрос/);
	assert.match(prompts[0].text, /Ответ в ветке/);
	await page.setInputFiles('#picker', 'LICENSE.zod');
	await page.evaluate(() => {
		const source = document.createElement('input');
		source.type = 'file';
		source.id = 'source';
		source.hidden = true;
		document.body.append(source);
	});
	await page.setInputFiles('#source', 'README.md');
	await page.evaluate(() => {
		const clipboardData = new DataTransfer();
		clipboardData.items.add(document.querySelector('#source').files[0]);
		document.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste', {
			clipboardData, bubbles: true, cancelable: true,
		}));
	});
	assert.equal(await page.locator('#attachments button').count(), 2);
	await page.locator('#attachments button').first().click();
	await page.fill('textarea', 'ответ');
	await page.press('textarea', 'Enter');
	await page.waitForFunction(() => !document.querySelector('textarea').value);
	await page.click('#closeThread');
	assert.equal(await page.inputValue('textarea'), 'черновик');
	await page.locator('#attachments').getByText(/LICENSE.zod/).click();
	await page.click('#back');
	await page.fill('#query', 'alex');
	await page.click('#people');
	await page.getByText('Написать лично').waitFor();
	await page.getByText('@alex').click();
	await page.fill('textarea', 'личное');
	await page.click('#send');
	await page.waitForFunction(() => !document.querySelector('textarea').value);
	assert.deepEqual(sent, [
		{ channel_id: channel, root_id: root, message: 'ответ', file_ids: [fileId] },
		{ channel_id: direct, root_id: '', message: 'личное' },
	]);
	assert.equal(await page.evaluate(() => document.body.scrollWidth), 360);
	await page.evaluate((chip) => window.reopen(chip), chips[1]);
	await page.locator('#replies .selected').getByText('Ответ в ветке').waitFor();
	await page.setContent(html.replace('<script src="main.js"></script>', ''));
	await page.addScriptTag({ content: `${bundle.outputFiles[0].text}
		panel.mount({
			storage: { get: async () => window.saved },
			serviceRequest: window.request, attach: window.attach, setBadge: async () => {},
			onSession: () => {}, onItem: callback => callback(${JSON.stringify(links[0])}),
			close: async () => { document.body.dataset.closed = 'true'; }
		}, { surface: 'dialog' });` });
	await page.click('#attachThread');
	await page.waitForFunction(() => document.body.dataset.closed === 'true');
	assert.equal(chips[2].id, `thread-${root}`);
	assert.match(chips[2].text, /Вопрос[\s\S]+Ответ в ветке/);
});
