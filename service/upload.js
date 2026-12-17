export function decodeUpload(buffer) {
	const split = buffer.indexOf(10);
	if (split < 1 || split > 4096) throw 400;
	const { channel, name, type } = JSON.parse(buffer.toString('utf8', 0, split));
	return { action: 'upload', channel, name, type, bytes: buffer.subarray(split + 1) };
}
