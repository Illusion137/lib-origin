import { ELECTRON_NATIVE_BRIDGE_KEY } from '@native/electron/electron_protocol';

export type NativePlatform = 'NODE' | 'REACT_NATIVE' | 'WEB' | 'ELECTRON_RENDERER';

export function get_native_platform(): NativePlatform {
	if (ELECTRON_NATIVE_BRIDGE_KEY in globalThis) return 'ELECTRON_RENDERER';
	if (typeof process !== 'undefined' && typeof process.versions === 'object' && !!process.versions.electron) return 'NODE';
	if (typeof document !== 'undefined') return 'WEB';
	if (typeof navigator !== 'undefined' && (navigator as any).product === 'ReactNative') return 'REACT_NATIVE';
	return 'NODE';
}
