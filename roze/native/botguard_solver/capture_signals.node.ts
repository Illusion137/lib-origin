interface SignalRecord { reg: number; tag: number | null; data: number[] }

const SIGNAL_HOOKS: [anchor: string, insert: string][] = [
	['mb=function(a,P,t,f,D,N,m,w,W){', 'globalThis.__SIGMB&&globalThis.__SIGMB(P,f,a);'],
	['L7=function(a,P,t,f,D,N,m,w,W,Y){', 'globalThis.__SIGL7&&globalThis.__SIGL7(a,D,f);']
];
function apply_hooks(source: string): string {
	for (const [anchor, insert] of SIGNAL_HOOKS) source = source.split(anchor).join(anchor + insert);
	return source;
}
function strip_hooks(source: string): string {
	for (const [, insert] of SIGNAL_HOOKS) source = source.split(insert).join('');
	return source;
}

function mask_realm(realm: typeof globalThis): void {
	const fn = realm.Function;
	if (!fn || (fn.prototype.toString as { __masked?: boolean }).__masked) return;
	// eslint-disable-next-line @typescript-eslint/unbound-method
	const original = fn.prototype.toString;
	const masked = function toString(this: unknown): string {
		let source = original.call(this);
		if (source.includes('globalThis.__SIG')) source = strip_hooks(source);
		if (this === masked) return 'function toString() { [native code] }';
		return source;
	};
	(masked as { __masked?: boolean }).__masked = true;
	Object.defineProperty(fn.prototype, 'toString', { value: masked, writable: true, configurable: true });
}

export interface CapturedSignals {
	records: SignalRecord[];
	text: (reg: number) => string;
	strings: (reg: number, min?: number) => string[];
}

export function install_signal_capture(win: typeof globalThis): CapturedSignals {
	const records: SignalRecord[] = [];
	const to_bytes = (data: unknown): number[] => { try { return Array.from(data as ArrayLike<number>).map(n => Number(n) & 255); } catch { return []; } };
	(globalThis as Record<string, unknown>).__SIGMB = (reg: number, tag: unknown, data: unknown) => records.push({ reg, tag: typeof tag === 'number' ? tag & 255 : null, data: to_bytes(data) });
	(globalThis as Record<string, unknown>).__SIGL7 = (reg: number, tag: unknown, data: unknown) => records.push({ reg, tag: typeof tag === 'number' ? tag & 255 : null, data: to_bytes(data) });

	mask_realm(globalThis);
	mask_realm(win);
	try {
		const cw = Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, 'contentWindow');
		if (cw?.get) Object.defineProperty(win.HTMLIFrameElement.prototype, 'contentWindow', { get(this: unknown) { const r = cw.get!.call(this); try { mask_realm(r as typeof globalThis); } catch { /* cross-realm */ } return r; }, configurable: true });
	} catch { /* no iframe proto */ }

	// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-conversion
	(globalThis as Record<string, unknown>).trustedTypes = { createPolicy: () => ({ createScript: (s: string) => apply_hooks(String(s)), createHTML: (s: string) => String(s), createScriptURL: (s: string) => String(s) }) };

	const bytes_of = (reg: number) => records.filter(r => r.reg === reg).flatMap(r => (r.tag === null ? [] : [r.tag]).concat(r.data));
	return {
		records,
		text: reg => bytes_of(reg).map(b => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join(''),
		strings: (reg, min = 4) => (bytes_of(reg).map(b => (b >= 32 && b < 127 ? String.fromCharCode(b) : '\n')).join('').match(new RegExp(`[\\x20-\\x7e]{${min},}`, 'g')) ?? [])
	};
}
