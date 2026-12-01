const ALLOWED_ORIGIN = 'https://illusi.sumii.me';
const FORBIDDEN_HEADER = /^(cookie|cookie2|origin|referer|user-agent|host|connection|keep-alive|via|dnt|sec-.*|proxy-.*)$/i;
const TAB_ID_NONE = -1;
const url_locks = new Map();
let next_rule_id = 1;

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

function url_filter(url) {
	const special = url.search(/[|*^]/);
	return special === -1 ? `|${url}|` : `|${url.slice(0, special)}`;
}

async function with_header_rule(url, headers, run) {
	if (headers.length === 0) return run();

	const previous = url_locks.get(url) ?? Promise.resolve();
	let release;
	const current = previous.then(() => new Promise((resolve) => { release = resolve; }));
	url_locks.set(url, current);
	await previous;

	const id = next_rule_id++;
	try {
		await chrome.declarativeNetRequest.updateSessionRules({
			removeRuleIds: [id],
			addRules: [{
				id,
				priority: 1,
				action: {
					type: 'modifyHeaders',
					requestHeaders: headers.map(([header, value]) => ({ header, operation: 'set', value })),
				},
				condition: {
					urlFilter: url_filter(url),
					tabIds: [TAB_ID_NONE],
					resourceTypes: ['xmlhttprequest', 'other'],
				},
			}],
		});
		return await run();
	} finally {
		await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] });
		release();
		if (url_locks.get(url) === current) url_locks.delete(url);
	}
}

function safe_post(port, message) {
	try {
		port.postMessage(message);
		return true;
	} catch {
		return false;
	}
}

async function proxy_fetch(port, request, signal) {
	const headers = new Headers();
	const forbidden = [];
	for (const [name, value] of request.headers) {
		if (FORBIDDEN_HEADER.test(name)) forbidden.push([name, value]);
		else headers.append(name, value);
	}

	try {
		const response = await with_header_rule(request.url, forbidden, () => fetch(request.url, {
			method: request.method,
			headers,
			body: request.body ? base64_to_bytes(request.body) : undefined,
			credentials: request.credentials,
			redirect: request.redirect,
			cache: request.cache,
			signal,
		}));

		if (!safe_post(port, {
			type: 'head',
			status: response.status,
			statusText: response.statusText,
			headers: [...response.headers],
			url: response.url,
			redirected: response.redirected,
		})) return;

		if (response.body) {
			const reader = response.body.getReader();
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!safe_post(port, { type: 'chunk', data: bytes_to_base64(value) })) return reader.cancel();
			}
		}
		safe_post(port, { type: 'end' });
	} catch (error) {
		if (!signal.aborted) safe_post(port, { type: 'error', message: String(error?.message ?? error) });
	}
}

chrome.runtime.onConnect.addListener((port) => {
	if (port.name !== 'iext:fetch' || port.sender?.origin !== ALLOWED_ORIGIN) {
		port.disconnect();
		return;
	}

	const controller = new AbortController();
	let started = false;
	port.onDisconnect.addListener(() => controller.abort());
	port.onMessage.addListener((request) => {
		if (started) return;
		started = true;
		proxy_fetch(port, request, controller.signal);
	});
});
