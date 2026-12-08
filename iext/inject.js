(() => {
	if (window.__IEXT__) return;

	const SOURCE_PAGE = 'iext:page';
	const SOURCE_EXT = 'iext:ext';
	const NULL_BODY_STATUSES = [101, 103, 204, 205, 304];
	const native_fetch = window.fetch.bind(window);
	const pending = new Map();
	let next_id = 0;

	function post(message, transfer = []) {
		window.postMessage({ source: SOURCE_PAGE, ...message }, location.origin, transfer);
	}

	function should_proxy(url) {
		const parsed = new URL(url, location.href);
		return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin !== location.origin;
	}

	window.addEventListener('message', (event) => {
		if (event.source !== window || event.data?.source !== SOURCE_EXT) return;
		const entry = pending.get(event.data.id);
		if (!entry) return;
		switch (event.data.type) {
			case 'head':
				entry.on_head(event.data);
				break;
			case 'chunk':
				entry.on_chunk(new Uint8Array(event.data.data));
				break;
			case 'end':
				pending.delete(event.data.id);
				entry.on_end();
				break;
			case 'error':
				pending.delete(event.data.id);
				entry.on_error(new TypeError(event.data.message));
				break;
		}
	});

	async function iext_fetch(input, init) {
		const url = input instanceof Request ? input.url : String(input instanceof URL ? input.href : input);
		if (!should_proxy(url)) return native_fetch(input, init);

		const request = new Request(input, init);
		const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
		const content_type = request.headers.get('content-type');
		if (content_type && !headers.has('content-type')) headers.set('content-type', content_type);
		const body = request.method === 'GET' || request.method === 'HEAD' ? null : await request.arrayBuffer();
		const signal = request.signal;
		if (signal.aborted) throw signal.reason;

		const id = ++next_id;
		return new Promise((resolve, reject) => {
			let controller = null;
			let settled = false;
			const stream = new ReadableStream({
				start(c) { controller = c; },
				cancel() {
					pending.delete(id);
					post({ type: 'abort', id });
				},
			});
			const on_abort = () => {
				if (!pending.delete(id)) return;
				post({ type: 'abort', id });
				if (settled) controller.error(signal.reason);
				else reject(signal.reason);
			};
			const cleanup = () => signal.removeEventListener('abort', on_abort);
			signal.addEventListener('abort', on_abort);

			pending.set(id, {
				on_head(head) {
					settled = true;
					const null_body = request.method === 'HEAD' || NULL_BODY_STATUSES.includes(head.status);
					const response = new Response(null_body ? null : stream, {
						status: head.status,
						statusText: head.statusText,
						headers: head.headers,
					});
					Object.defineProperties(response, {
						url: { value: head.url },
						redirected: { value: head.redirected },
					});
					resolve(response);
				},
				on_chunk(bytes) {
					controller.enqueue(bytes);
				},
				on_end() {
					cleanup();
					controller.close();
				},
				on_error(error) {
					cleanup();
					if (settled) controller.error(error);
					else reject(error);
				},
			});

			post({
				type: 'fetch',
				id,
				url: request.url,
				method: request.method,
				headers: [...headers],
				body,
				credentials: request.credentials,
				redirect: request.redirect,
				cache: request.cache,
			}, body ? [body] : []);
		});
	}

	Object.defineProperty(window, '__IEXT__', {
		value: Object.freeze({ version: '1.0.0', fetch: iext_fetch, native_fetch }),
	});
	window.fetch = iext_fetch;
	window.dispatchEvent(new Event('iext:ready'));
})();
