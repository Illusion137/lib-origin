import type { Alerts } from '@native/alerts/alerts.base';
import { define_native_module } from '@native/native_module';

const alerts_module = define_native_module<Alerts>('alerts/Alerts', {
	WEB: async () => (await import('./alerts.web.ts')).web_alerts,
	NODE: async () => (await import('./alerts.node.ts')).node_alerts,
	REACT_NATIVE: async () => (await import('./alerts.mobile.ts')).mobile_alerts,
	ELECTRON_RENDERER: async () => (await import('./alerts.web.ts')).web_alerts,
	TAURI: async () => (await import('./alerts.web.ts')).web_alerts
});

export async function load_native_alerts(): Promise<Alerts> {
	return await alerts_module.load();
}

export function alerts(): Alerts {
	return alerts_module.get();
}
