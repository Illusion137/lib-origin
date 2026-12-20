import type { ProxyFetch } from '@native/proxyfetch/proxyfetch.base';

export const tauri_proxyfetch: ProxyFetch = async (input, { proxy, ...init }) =>
	await fetch(input, { ...init, proxy: { all: `http://${proxy.ip}:${proxy.port}` } } as RequestInit);
