import type { MiscNative } from '@native/miscnative/miscnative.base';

let wake_lock: WakeLockSentinel | null = null;
let listening = false;

async function request_wake_lock(): Promise<void> {
	if (!('wakeLock' in navigator) || (wake_lock !== null && !wake_lock.released)) return;
	wake_lock = await navigator.wakeLock.request('screen').catch(() => null);
}

export const web_miscnative: MiscNative = {
	keep_mobile_awake: async () => {
		await request_wake_lock();
		if (listening) return;
		listening = true;
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'visible') void request_wake_lock();
		});
	}
};
