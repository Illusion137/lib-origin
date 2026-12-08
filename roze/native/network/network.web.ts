import type { Network, NetworkConnectionType, NetworkStateInfo, WaitForInternetOptions } from '@native/network/network.base';

interface NetworkInformation extends EventTarget {
	type?: string;
}

function connection(): NetworkInformation | undefined {
	return (navigator as Navigator & { connection?: NetworkInformation }).connection;
}

function map_type(type?: string): NetworkConnectionType {
	switch (type) {
		case 'wifi': return 'WIFI';
		case 'cellular': return 'CELLULAR';
		case 'ethernet': return 'ETHERNET';
		case 'bluetooth': return 'BLUETOOTH';
		case 'wimax': return 'WIMAX';
		case 'other': return 'OTHER';
		case 'none': return 'NONE';
		default: return navigator.onLine ? 'UNKNOWN' : 'NONE';
	}
}

function current_state(): NetworkStateInfo {
	return {
		type: map_type(connection()?.type),
		is_connected: navigator.onLine,
		is_internet_reachable: navigator.onLine
	};
}

function subscribe(listener: (state: NetworkStateInfo) => void): () => void {
	const on_change = () => listener(current_state());
	window.addEventListener('online', on_change);
	window.addEventListener('offline', on_change);
	connection()?.addEventListener('change', on_change);
	return () => {
		window.removeEventListener('online', on_change);
		window.removeEventListener('offline', on_change);
		connection()?.removeEventListener('change', on_change);
	};
}

export const web_network: Network = {
	ip_address: async () => '127.0.0.1',
	network_state: async () => current_state(),
	wifi_connected: async () => connection()?.type === 'wifi',
	has_internet: async () => navigator.onLine,
	is_connected: async () => navigator.onLine,
	is_airplane_mode: async () => false,
	wait_for_internet: async (options?: WaitForInternetOptions) => {
		if (navigator.onLine) return true;
		const timeout_ms = options?.timeout_ms ?? 30000;
		return new Promise<boolean>((resolve) => {
			let settled = false;
			const finish = (value: boolean) => {
				if (settled) return;
				settled = true;
				unsubscribe();
				clearTimeout(timer);
				resolve(value);
			};
			const unsubscribe = subscribe((state) => {
				if (state.is_internet_reachable) finish(true);
			});
			const timer = setTimeout(() => finish(false), timeout_ms);
		});
	},
	subscribe
};
