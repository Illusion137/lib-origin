import type { ProxyFetchInit } from '@native/proxyfetch/proxyfetch.base';
import { node_proxyfetch } from '@native/proxyfetch/proxyfetch.node';

export interface ElectronProxyFetchResponse {
	url: string;
	status: number;
	statusText: string;
	headers: [string, string][];
	body: ArrayBuffer;
}

export const electron_main_proxyfetch = {
	fetch: async (input: string, init: ProxyFetchInit): Promise<ElectronProxyFetchResponse> => {
		const response = await node_proxyfetch(input, init);
		return {
			url: response.url,
			status: response.status,
			statusText: response.statusText,
			headers: [...response.headers],
			body: await response.arrayBuffer()
		};
	}
};
