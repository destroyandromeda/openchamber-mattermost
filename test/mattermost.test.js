import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { packageManifestSchema } from '@openchamber/sdk/schemas';
import { createClient } from '../service/client.js';

const server = 'https://chat.example.com';
const user = 'u'.repeat(26);
const team = 't'.repeat(26);
const channel = 'c'.repeat(26);
const direct = 'd'.repeat(26);
const peer = 'p'.repeat(26);
const root = 'r'.repeat(26);
const sent = [];

async function mock(url, options) {
	assert.equal(new URL(url).origin, server);
	assert.equal(options.redirect, 'error');
	const path = new URL(url).pathname.slice('/api/v4'.length);
	const post = { id: root, channel_id: channel, user_id: peer, message: '<b>Вопрос</b>', create_at: 1 };
	const routes = {
		'/users/me': { id: user, username: 'me' },
		'/users/me/teams': [{ id: team, display_name: 'Team' }],
		[`/users/me/teams/${team}/channels`]: [
			{ id: channel, type: 'O', display_name: 'Проект', total_msg_count: 0 },
			{ id: direct, type: 'D', name: `${user}__${peer}`, total_msg_count: 0 },
		],
		[`/users/me/teams/${team}/channels/members`]: [],
		'/users/ids': [{ id: peer, username: 'alex' }],
		'/users/search': [{ id: peer, username: 'alex' }],
		'/channels/direct': { id: direct },
		[`/channels/${channel}/posts`]: { posts: { [root]: post } },
		[`/channels/${direct}/posts`]: { posts: {} },
		[`/posts/${root}/thread`]: { posts: { [root]: post } },
		'/posts': { id: 'new' },
	};
	if (path === '/posts') sent.push(JSON.parse(options.body));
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
	await host.exposeFunction('request', async ({ body }) => {
		const data = JSON.parse(body);
		if (data.action === 'session') return { status: 401 };
		if (data.action === 'login') assert.equal(data.server, server);
		return { status: 200, body: JSON.stringify(await client(data)) };
	});
	await host.exposeFunction('compose', (value) => prompts.push(value));
	await host.setContent('<iframe sandbox="allow-scripts" width="360" height="640"></iframe>');
	const page = host.frames()[1];
	const html = await readFile('panel/index.html', 'utf8');
	await page.setContent(html.replace('<script src="main.js"></script>', ''));
	await page.addStyleTag({ path: 'panel/style.css' });
	await page.addScriptTag({
		type: 'module',
		content: `${await readFile('src/panel.js', 'utf8')}
			mount({ serviceRequest: window.request, compose: window.compose, setBadge: async () => {} });`,
	});
	await page.fill('#server', server);
	await page.fill('#token', 'test-fixture');
	await page.getByText('Подключиться').click();
	await page.getByText('# Проект').click();
	await page.getByText('<b>Вопрос</b>').waitFor();
	await page.fill('textarea', 'черновик');
	await page.getByText('Ответить', { exact: true }).click();
	await page.getByText('<b>Вопрос</b>').waitFor();
	await page.click('#agent');
	await page.getByText('Тред добавлен', { exact: false }).waitFor();
	assert.equal(prompts[0].mode, 'append');
	assert.match(prompts[0].text, /Вопрос/);
	await page.fill('textarea', 'ответ');
	await page.press('textarea', 'Enter');
	await page.waitForFunction(() => !document.querySelector('textarea').value);
	await page.click('#back');
	assert.equal(await page.inputValue('textarea'), 'черновик');
	await page.click('#back');
	await page.fill('#query', 'alex');
	await page.click('#people');
	await page.getByText('Написать лично').waitFor();
	await page.getByText('@alex').click();
	await page.fill('textarea', 'личное');
	await page.click('#send');
	await page.waitForFunction(() => !document.querySelector('textarea').value);
	assert.deepEqual(sent, [
		{ channel_id: channel, root_id: root, message: 'ответ' },
		{ channel_id: direct, root_id: '', message: 'личное' },
	]);
	assert.equal(await page.evaluate(() => document.body.scrollWidth), 360);
});
