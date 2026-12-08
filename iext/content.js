const SOURCE_PAGE = 'iext:page';
const SOURCE_EXT = 'iext:ext';
const ports = new Map();

function post(message, transfer = []) {
	window.postMessage({ source: SOURCE_EXT, ...message }, location.origin, transfer);
}

function bytes_to_base64(bytes) {
	let binary = '';
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
	}
	return btoa(binary);
}

function base64_to_bytes(base64) {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function start_fetch(message) {
	const { id } = message;
	const port = chrome.runtime.connect({ name: 'iext:fetch' });
	ports.set(id, port);

	port.onMessage.addListener((response) => {
		if (response.type === 'chunk') {
			const bytes = base64_to_bytes(response.data);
			post({ id, type: 'chunk', data: bytes.buffer }, [bytes.buffer]);
			return;
		}
		post({ id, ...response });
		if (response.type === 'end' || response.type === 'error') {
			ports.delete(id);
			port.disconnect();
		}
	});
	port.onDisconnect.addListener(() => {
		if (ports.delete(id)) post({ id, type: 'error', message: 'iext: extension disconnected' });
	});

	port.postMessage({
		url: message.url,
		method: message.method,
		headers: message.headers,
		body: message.body ? bytes_to_base64(new Uint8Array(message.body)) : null,
		credentials: message.credentials,
		redirect: message.redirect,
		cache: message.cache,
	});
}

window.addEventListener('message', (event) => {
	if (event.source !== window || event.data?.source !== SOURCE_PAGE) return;
	switch (event.data.type) {
		case 'fetch':
			start_fetch(event.data);
			break;
		case 'abort': {
			const port = ports.get(event.data.id);
			ports.delete(event.data.id);
			port?.disconnect();
			break;
		}
	}
});
