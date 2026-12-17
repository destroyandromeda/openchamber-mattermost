import { createServer } from 'node:http';
import { createClient } from './client.js';
import { decodeUpload } from './upload.js';

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const key = process.env.OPENCHAMBER_SERVICE_TOKEN;
if (!key || !port) throw new Error('Запустите через OpenChamber');

let client;
let version = 0;

async function handle(data) {
	if (data.action === 'logout') {
		version++;
		client = undefined;
		return null;
	}
	if (data.action === 'login') {
		const next = ++version;
		const session = await createClient(data.server, data.token);
		if (version !== next) throw new Error();
		client = session;
	}
	if (!client) throw 401;
	return client(data);
}

createServer(async (req, res) => {
	if (req.headers.authorization !== `Bearer ${key}`) return res.writeHead(401).end();
	if (req.method === 'GET' && req.url === '/health') return res.end('ok');
	const upload = req.url === '/upload';
	if (req.method !== 'POST' || (!upload && req.url !== '/mattermost')) return res.writeHead(404).end();

	try {
		const chunks = [];
		let size = 0;
		for await (const chunk of req) {
			if ((size += chunk.length) > (upload ? 50 * 1024 ** 2 + 4096 : 65536)) return res.writeHead(413).end();
			chunks.push(chunk);
		}
		const buffer = Buffer.concat(chunks);
		const result = await handle(upload ? decodeUpload(buffer) : JSON.parse(buffer.toString()));
		if (Buffer.isBuffer(result)) {
			res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
			return res.end(result);
		}
		res.setHeader('Content-Type', 'application/json');
		res.end(JSON.stringify(result));
	} catch (error) {
		res.writeHead(Number.isInteger(error) && error >= 400 && error <= 599 ? error : 502).end();
	}
}).listen(port, [127, 0, 0, 1].join('.'));
