import type { ProxyFetch } from '@native/proxyfetch/proxyfetch.base';
import type { ElectronProxyFetchResponse } from '@native/proxyfetch/proxyfetch.electron_main';
import { invoke } from '@native/electron/electron_renderer';

const null_body_statuses = new Set([101, 204, 205, 304]);

export const electron_proxyfetch: ProxyFetch = async (input, { signal: _signal, headers, ...init }) => {
	const result = await invoke({
		kind: 'call',
		module: 'proxyfetch',
		method: 'fetch',
		args: [input, { ...init, headers: headers === undefined ? undefined : [...new Headers(headers)] }]
	}) as ElectronProxyFetchResponse;
	const response = new Response(null_body_statuses.has(result.status) ? null : result.body, {
		status: result.status,
		statusText: result.statusText,
		headers: result.headers
	});
	Object.defineProperty(response, 'url', { value: result.url });
	return response;
};
