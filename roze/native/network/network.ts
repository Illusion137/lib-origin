import type { Network } from '@native/network/network.base';
import { define_native_module } from '@native/native_module';

const network_module = define_native_module<Network>('network/Network', {
	WEB: async () => (await import('./network.web.ts')).web_network,
	NODE: async () => (await import('./network.node.ts')).node_network,
	REACT_NATIVE: async () => (await import('./network.mobile.ts')).mobile_network,
	ELECTRON_RENDERER: async () => (await import('./network.web.ts')).web_network,
	TAURI: async () => (await import('./network.web.ts')).web_network
});

export async function load_native_network(): Promise<Network> {
	return await network_module.load();
}

export function network(): Network {
	return network_module.get();
}
