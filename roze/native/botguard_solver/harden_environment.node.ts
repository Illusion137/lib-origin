export const CHROME_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CONNECTION = { effectiveType: '4g', rtt: 0, downlink: 10, saveData: false, onchange: null };
const USER_ACTIVATION = { isActive: true, hasBeenActive: true };
function deferred_resolve<T>(delay_ms: number, value: T): Promise<T> {
	const g = globalThis as { window?: { document?: unknown } };
	const owner = g.window;
	return new Promise<T>((resolve) => {
		const timer = setTimeout(() => {
			if (owner && (g.window !== owner || owner.document === undefined)) return;
			resolve(value);
		}, delay_ms);
		if (typeof timer === 'object' && 'unref' in timer) timer.unref();
	});
}

const MEDIA_DEVICES = {
	ondevicechange: null,
	enumerateDevices: () => deferred_resolve(2000, [] as unknown[]),
	getSupportedConstraints: () => ({})
};
const KEYBOARD_LAYOUT_ENTRIES: [string, string][] = [
	['KeyK', 'k'], ['KeyG', 'g'], ['Digit2', '2'], ['Digit0', '0'], ['KeyV', 'v'], ['KeyA', 'a'], ['Backquote', '`'], ['KeyL', 'l'],
	['IntlBackslash', '§'], ['Quote', '\''], ['KeyW', 'w'], ['Digit8', '8'], ['KeyM', 'm'], ['KeyH', 'h'], ['Period', '.'], ['Digit7', '7'],
	['Digit1', '1'], ['KeyP', 'p'], ['KeyD', 'd'], ['KeyF', 'f'], ['KeyO', 'o'], ['KeyQ', 'q'], ['KeyC', 'c'], ['KeyN', 'n'],
	['BracketLeft', '['], ['KeyZ', 'z'], ['KeyY', 'y'], ['Digit3', '3'], ['Digit6', '6'], ['Digit5', '5'], ['KeyX', 'x'], ['Slash', '/'],
	['Backslash', '\\'], ['Comma', ','], ['Minus', '-'], ['Digit4', '4'], ['KeyB', 'b'], ['KeyT', 't'], ['Digit9', '9'], ['KeyS', 's'],
	['KeyI', 'i'], ['KeyU', 'u'], ['Equal', '='], ['KeyJ', 'j'], ['Semicolon', ';'], ['KeyR', 'r'], ['BracketRight', ']'], ['KeyE', 'e']
];
const KEYBOARD = { getLayoutMap: () => Promise.resolve(new Map(KEYBOARD_LAYOUT_ENTRIES)), lock: () => Promise.resolve(), unlock: () => undefined };
const GPU = { requestAdapter: () => deferred_resolve(16, null), getPreferredCanvasFormat: () => 'bgra8unorm', wgslLanguageFeatures: { size: 0 } };
const PDF_PLUGIN_NAMES = ['PDF Viewer', 'Chrome PDF Viewer', 'Chromium PDF Viewer', 'Microsoft Edge PDF Viewer', 'WebKit built-in PDF'] as const;
const PDF_MIME_SPECS: readonly { type: string; suffixes: string; description: string }[] = [
	{ type: 'application/pdf', suffixes: 'pdf', description: 'Portable Document Format' },
	{ type: 'text/pdf', suffixes: 'pdf', description: 'Portable Document Format' }
];
const plugin_array_meta = new WeakMap<object, { list: object[]; by_name: Map<string, object> }>();
const plugin_meta = new WeakMap<object, { name: string; filename: string; description: string; mimes: object[]; by_type: Map<string, object> }>();
const mime_array_meta = new WeakMap<object, { list: object[]; by_type: Map<string, object> }>();
const mime_meta = new WeakMap<object, { type: string; suffixes: string; description: string; enabledPlugin: object }>();
const patched_plugin_protos = new WeakSet<object>();

function native_prop_getter<T extends object>(name: string, getter: (self: T) => unknown, valid_receiver: (self: unknown) => self is T): () => unknown {
	const raw = function (this: unknown): unknown {
		if (!valid_receiver(this)) throw new TypeError('Illegal invocation');
		return getter(this);
	};
	const proxy = new Proxy(raw, {});
	try { Object.defineProperty(proxy, 'name', { value: `get ${name}`, configurable: true }); } catch { /* non-configurable */ }
	return proxy;
}

function patch_plugin_protos(realm: Record<string, unknown>): void {
	const def_getters = <T extends object>(proto: object, is_valid: (s: unknown) => s is T, entries: [string, (s: T) => unknown][]): void => {
		for (const [prop, getter] of entries) {
			Object.defineProperty(proto, prop, { get: native_prop_getter(prop, getter, is_valid), enumerable: true, configurable: true });
		}
	};
	const def_collection = (
		proto: object,
		is_valid: (s: unknown) => s is object,
		get_meta: (s: object) => { list: object[]; by_key: Map<string, object> }
	): void => {
		define_value(proto, 'item', native_fn('item', function (this: unknown, idx: number) { if (!is_valid(this)) throw new TypeError('Illegal invocation'); return get_meta(this).list[idx >>> 0] ?? null; }));
		define_value(proto, 'namedItem', native_fn('namedItem', function (this: unknown, name: string) { if (!is_valid(this)) throw new TypeError('Illegal invocation'); return get_meta(this).by_key.get(name) ?? null; }));
		try {
			Object.defineProperty(proto, Symbol.iterator, {
				value: native_fn('values', function* (this: unknown) { if (!is_valid(this)) throw new TypeError('Illegal invocation'); yield* get_meta(this).list; }),
				writable: true, enumerable: false, configurable: true
			});
		} catch { /* ignore */ }
	};

	const pa_proto = (realm.PluginArray as { prototype?: object } | undefined)?.prototype;
	if (pa_proto && !patched_plugin_protos.has(pa_proto)) {
		patched_plugin_protos.add(pa_proto);
		const is_pa = (s: unknown): s is object => typeof s === 'object' && s !== null && plugin_array_meta.has(s);
		def_getters(pa_proto, is_pa, [['length', s => plugin_array_meta.get(s)!.list.length]]);
		def_collection(pa_proto, is_pa, (s) => { const m = plugin_array_meta.get(s)!; return { list: m.list, by_key: m.by_name }; });
		define_value(pa_proto, 'refresh', native_fn('refresh', function (this: unknown) { if (!is_pa(this)) throw new TypeError('Illegal invocation'); }));
		reorder_proto_keys(pa_proto, ['length', 'item', 'namedItem', 'refresh']);
	}

	const p_proto = (realm.Plugin as { prototype?: object } | undefined)?.prototype;
	if (p_proto && !patched_plugin_protos.has(p_proto)) {
		patched_plugin_protos.add(p_proto);
		const is_p = (s: unknown): s is object => typeof s === 'object' && s !== null && plugin_meta.has(s);
		def_getters(p_proto, is_p, [
			['name', s => plugin_meta.get(s)!.name],
			['filename', s => plugin_meta.get(s)!.filename],
			['description', s => plugin_meta.get(s)!.description],
			['length', s => plugin_meta.get(s)!.mimes.length]
		]);
		def_collection(p_proto, is_p, (s) => { const m = plugin_meta.get(s)!; return { list: m.mimes, by_key: m.by_type }; });
		reorder_proto_keys(p_proto, ['name', 'filename', 'description', 'length', 'item', 'namedItem']);
	}

	const ma_proto = (realm.MimeTypeArray as { prototype?: object } | undefined)?.prototype;
	if (ma_proto && !patched_plugin_protos.has(ma_proto)) {
		patched_plugin_protos.add(ma_proto);
		const is_ma = (s: unknown): s is object => typeof s === 'object' && s !== null && mime_array_meta.has(s);
		def_getters(ma_proto, is_ma, [['length', s => mime_array_meta.get(s)!.list.length]]);
		def_collection(ma_proto, is_ma, (s) => { const m = mime_array_meta.get(s)!; return { list: m.list, by_key: m.by_type }; });
		reorder_proto_keys(ma_proto, ['length', 'item', 'namedItem']);
	}

	const m_proto = (realm.MimeType as { prototype?: object } | undefined)?.prototype;
	if (m_proto && !patched_plugin_protos.has(m_proto)) {
		patched_plugin_protos.add(m_proto);
		const is_m = (s: unknown): s is object => typeof s === 'object' && s !== null && mime_meta.has(s);
		def_getters(m_proto, is_m, [
			['type', s => mime_meta.get(s)!.type],
			['suffixes', s => mime_meta.get(s)!.suffixes],
			['description', s => mime_meta.get(s)!.description],
			['enabledPlugin', s => mime_meta.get(s)!.enabledPlugin]
		]);
		reorder_proto_keys(m_proto, ['type', 'suffixes', 'description', 'enabledPlugin']);
	}
}

function build_plugins_surface(realm?: Record<string, unknown>): { plugins: object; mimeTypes: object } {
	if (realm) patch_plugin_protos(realm);
	const pa_proto = (realm?.PluginArray as { prototype?: object } | undefined)?.prototype ?? Object.prototype;
	const p_proto = (realm?.Plugin as { prototype?: object } | undefined)?.prototype ?? Object.prototype;
	const ma_proto = (realm?.MimeTypeArray as { prototype?: object } | undefined)?.prototype ?? Object.prototype;
	const m_proto = (realm?.MimeType as { prototype?: object } | undefined)?.prototype ?? Object.prototype;

	const plugins_obj = Object.create(pa_proto) as Record<string, unknown>;
	const mime_types_obj = Object.create(ma_proto) as Record<string, unknown>;
	const plugin_list: object[] = [];
	const plugin_by_name = new Map<string, object>();
	const mime_list: object[] = [];
	const mime_by_type = new Map<string, object>();

	for (let i = 0; i < PDF_PLUGIN_NAMES.length; i++) {
		const pname = PDF_PLUGIN_NAMES[i];
		const plugin_obj = Object.create(p_proto) as Record<string, unknown>;
		const p_mimes: object[] = [];
		const p_by_type = new Map<string, object>();
		for (let j = 0; j < PDF_MIME_SPECS.length; j++) {
			const spec = PDF_MIME_SPECS[j];
			const mime_obj = Object.create(m_proto) as object;
			mime_meta.set(mime_obj, { type: spec.type, suffixes: spec.suffixes, description: spec.description, enabledPlugin: plugin_obj });
			if (m_proto === Object.prototype) {
				Object.assign(mime_obj, { type: spec.type, suffixes: spec.suffixes, description: spec.description, enabledPlugin: plugin_obj });
			}
			p_mimes.push(mime_obj);
			p_by_type.set(spec.type, mime_obj);
			Object.defineProperty(plugin_obj, String(j), { value: mime_obj, writable: false, enumerable: true, configurable: true });
			if (i === 0) {
				mime_list.push(mime_obj);
				mime_by_type.set(spec.type, mime_obj);
				Object.defineProperty(mime_types_obj, String(j), { value: mime_obj, writable: false, enumerable: true, configurable: true });
			}
		}
		for (const spec of PDF_MIME_SPECS) {
			const m = p_by_type.get(spec.type)!;
			Object.defineProperty(plugin_obj, spec.type, { value: m, writable: false, enumerable: false, configurable: true });
		}
		plugin_meta.set(plugin_obj, { name: pname, filename: 'internal-pdf-viewer', description: 'Portable Document Format', mimes: p_mimes, by_type: p_by_type });
		if (p_proto === Object.prototype) {
			Object.defineProperties(plugin_obj, {
				name: { value: pname, enumerable: false, configurable: true },
				filename: { value: 'internal-pdf-viewer', enumerable: false, configurable: true },
				description: { value: 'Portable Document Format', enumerable: false, configurable: true },
				length: { value: p_mimes.length, enumerable: false, configurable: true },
				item: { value: (idx: number) => p_mimes[idx >>> 0] ?? null, enumerable: false, configurable: true },
				namedItem: { value: (k: string) => p_by_type.get(k) ?? null, enumerable: false, configurable: true }
			});
		}
		plugin_list.push(plugin_obj);
		plugin_by_name.set(pname, plugin_obj);
		Object.defineProperty(plugins_obj, String(i), { value: plugin_obj, writable: false, enumerable: true, configurable: true });
	}
	for (const pname of PDF_PLUGIN_NAMES) {
		Object.defineProperty(plugins_obj, pname, { value: plugin_by_name.get(pname)!, writable: false, enumerable: false, configurable: true });
	}
	for (const spec of PDF_MIME_SPECS) {
		Object.defineProperty(mime_types_obj, spec.type, { value: mime_by_type.get(spec.type)!, writable: false, enumerable: false, configurable: true });
	}
	plugin_array_meta.set(plugins_obj, { list: plugin_list, by_name: plugin_by_name });
	mime_array_meta.set(mime_types_obj, { list: mime_list, by_type: mime_by_type });
	if (pa_proto === Object.prototype) {
		Object.defineProperties(plugins_obj, {
			length: { value: plugin_list.length, enumerable: false, configurable: true },
			item: { value: (idx: number) => plugin_list[idx >>> 0] ?? null, enumerable: false, configurable: true },
			namedItem: { value: (k: string) => plugin_by_name.get(k) ?? null, enumerable: false, configurable: true },
			refresh: { value: () => undefined, enumerable: false, configurable: true }
		});
		Object.defineProperties(mime_types_obj, {
			length: { value: mime_list.length, enumerable: false, configurable: true },
			item: { value: (idx: number) => mime_list[idx >>> 0] ?? null, enumerable: false, configurable: true },
			namedItem: { value: (k: string) => mime_by_type.get(k) ?? null, enumerable: false, configurable: true }
		});
	}
	return { plugins: plugins_obj, mimeTypes: mime_types_obj };
}

const DEFAULT_PLUGIN_SURFACE = build_plugins_surface();
class PermissionsStub {
	query(): Promise<{ state: string; onchange: null }> {
		if (!(this instanceof PermissionsStub)) return Promise.reject(new TypeError('Failed to execute \'query\' on \'Permissions\': Illegal invocation'));
		return Promise.resolve({ state: 'prompt', onchange: null });
	}
}
define_value(PermissionsStub.prototype, 'query', native_fn('query', function (this: unknown): Promise<{ state: string; onchange: null }> {
	if (!(this instanceof PermissionsStub)) return Promise.reject(new TypeError('Failed to execute \'query\' on \'Permissions\': Illegal invocation'));
	return Promise.resolve({ state: 'prompt', onchange: null });
}));
const PERMISSIONS = new PermissionsStub();
class PerformanceMemoryStub {
	jsHeapSizeLimit: number; totalJSHeapSize: number; usedJSHeapSize: number;
	constructor(jsHeapSizeLimit: number, totalJSHeapSize: number, usedJSHeapSize: number) {
		this.jsHeapSizeLimit = jsHeapSizeLimit; this.totalJSHeapSize = totalJSHeapSize; this.usedJSHeapSize = usedJSHeapSize;
	}

	toJSON() { return { jsHeapSizeLimit: this.jsHeapSizeLimit, totalJSHeapSize: this.totalJSHeapSize, usedJSHeapSize: this.usedJSHeapSize }; }
}
const PERFORMANCE_MEMORY = new PerformanceMemoryStub(4294967296, 11900000, 10000000);
export class PerformanceNavigationTimingStub {
	toJSON(): object { return this; }
}
const ANCESTOR_ORIGINS = { length: 0, item: () => null, contains: () => false };

const UA_BRANDS = [{ brand: 'Google Chrome', version: '131' }, { brand: 'Chromium', version: '131' }, { brand: 'Not_A Brand', version: '24' }];
const USER_AGENT_DATA = {
	brands: UA_BRANDS,
	mobile: false,
	platform: 'macOS',
	getHighEntropyValues: (_hints: string[]) => Promise.resolve({ brands: UA_BRANDS, mobile: false, platform: 'macOS', architecture: 'x86', bitness: '64', model: '', platformVersion: '14.0.0', uaFullVersion: '131.0.0.0', fullVersionList: UA_BRANDS }),
	toJSON: () => ({ brands: UA_BRANDS, mobile: false, platform: 'macOS' })
};

const NAVIGATOR_OVERRIDES: Record<string, unknown> = {
	userAgent: CHROME_USER_AGENT,
	appVersion: CHROME_USER_AGENT.replace('Mozilla/', ''),
	platform: 'MacIntel',
	vendor: 'Google Inc.',
	vendorSub: '',
	deviceMemory: 8,
	hardwareConcurrency: 8,
	language: 'en-US',
	languages: ['en-US'],
	webdriver: false,
	maxTouchPoints: 0,
	pdfViewerEnabled: true,
	doNotTrack: null,
	plugins: DEFAULT_PLUGIN_SURFACE.plugins,
	mimeTypes: DEFAULT_PLUGIN_SURFACE.mimeTypes,
	permissions: PERMISSIONS,
	connection: CONNECTION,
	mediaDevices: MEDIA_DEVICES,
	keyboard: KEYBOARD,
	gpu: GPU,
	userActivation: USER_ACTIVATION,
	userAgentData: USER_AGENT_DATA,
	presentation: { defaultRequest: null, receiver: null },
	wakeLock: { request: (_type: string) => Promise.reject(new Error('not allowed')) },
	hid: { getDevices: () => Promise.resolve([]), requestDevice: () => Promise.resolve([]), addEventListener: () => undefined, removeEventListener: () => undefined },
	serial: { getPorts: () => Promise.resolve([]), requestPort: () => Promise.reject(new Error('not allowed')), addEventListener: () => undefined, removeEventListener: () => undefined },
	usb: { getDevices: () => Promise.resolve([]), requestDevice: () => Promise.reject(new Error('not allowed')), addEventListener: () => undefined, removeEventListener: () => undefined },
	bluetooth: { getAvailability: () => Promise.resolve(false), getDevices: () => Promise.resolve([]), requestDevice: () => Promise.reject(new Error('not allowed')), addEventListener: () => undefined, removeEventListener: () => undefined },
	xr: undefined,
	ink: undefined,
	scheduling: { isInputPending: () => false }
};

const SCREEN_OVERRIDES: Record<string, number> = {
	width: 1470, height: 956, availWidth: 1470, availHeight: 923, colorDepth: 30, pixelDepth: 30, availLeft: 0, availTop: 33
};

function native_getter(name: string, value: unknown, valid_receiver?: (self: unknown) => boolean): () => unknown {
	const raw = function (this: unknown): unknown {
		if (valid_receiver && !valid_receiver(this)) throw new TypeError('Illegal invocation');
		return value;
	};
	const proxy = new Proxy(raw, {});
	try { Object.defineProperty(proxy, 'name', { value: `get ${name}`, configurable: true }); } catch { /* non-configurable */ }
	return proxy;
}

function native_fn<T extends (...args: never[]) => unknown>(name: string, fn: T): T {
	const proxy = new Proxy(fn, {});
	try { Object.defineProperty(proxy, 'name', { value: name, configurable: true }); } catch { /* non-configurable */ }
	return proxy;
}

function define(target: object, key: string, value: unknown, valid_receiver?: (self: unknown) => boolean): void {
	try { Object.defineProperty(target, key, { get: native_getter(key, value, valid_receiver), configurable: true }); } catch { /* non-configurable */ }
}

function define_value(target: object, key: string, value: unknown): void {
	try { Object.defineProperty(target, key, { value, writable: true, configurable: true }); } catch { /* non-configurable */ }
}

// Chrome WebIDL prototypes list IDL attributes/methods before `constructor`.
function make_idl_stub(name: string, proto_props: string[]): new () => object {
	const Ctor = function (this: object) { /* stub */ } as unknown as new () => object;
	try { Object.defineProperty(Ctor, 'name', { value: name, configurable: true }); } catch { /* ignore */ }
	const proto = Ctor.prototype as Record<string, unknown>;
	try { Reflect.deleteProperty(proto, 'constructor'); } catch { /* ignore */ }
	const is_inst = (self: unknown): boolean => self instanceof Ctor;
	for (const prop of proto_props) define(proto, prop, undefined, is_inst);
	define_value(proto, 'constructor', Ctor);
	return Ctor;
}

const CHROME_IDL_STUBS: [string, string[]][] = [
	['CSSPositionTryDescriptors', [
		'margin', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft', 'marginBlock', 'marginBlockStart', 'marginBlockEnd',
		'marginInline', 'marginInlineStart', 'marginInlineEnd', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
		'margin-block', 'margin-block-start', 'margin-block-end', 'margin-inline', 'margin-inline-start', 'margin-inline-end',
		'inset', 'insetBlock', 'insetBlockStart', 'insetBlockEnd', 'insetInline', 'insetInlineStart', 'insetInlineEnd',
		'top', 'left', 'right', 'bottom', 'inset-block', 'inset-block-start', 'inset-block-end', 'inset-inline',
		'inset-inline-start', 'inset-inline-end', 'width', 'minWidth', 'maxWidth', 'height', 'minHeight', 'maxHeight',
		'blockSize', 'minBlockSize', 'maxBlockSize', 'inlineSize', 'minInlineSize', 'maxInlineSize', 'min-width', 'max-width',
		'min-height', 'max-height', 'block-size', 'min-block-size', 'max-block-size', 'inline-size', 'min-inline-size', 'max-inline-size',
		'placeSelf', 'alignSelf', 'justifySelf', 'place-self', 'align-self', 'justify-self', 'positionAnchor', 'position-anchor',
		'positionArea', 'position-area'
	]],
	['XRView', ['eye', 'recommendedViewportScale', 'requestViewportScale', 'isFirstPersonObserver', 'camera', 'transform', 'projectionMatrix']],
	['CSSSkewX', ['ax']],
	['ImageCapture', ['track', 'getPhotoCapabilities', 'getPhotoSettings', 'grabFrame', 'takePhoto']],
	['SVGFEBlendElement', ['in1', 'in2', 'mode', 'x', 'y', 'width', 'height', 'result']],
	['SpeechSynthesisEvent', ['utterance', 'charIndex', 'charLength', 'elapsedTime', 'name']]
];

class IntersectionObserverStub {
	private cb: (entries: unknown[], observer: IntersectionObserverStub) => void;
	private delay_ms: number;
	private pending = new Set<ReturnType<typeof setTimeout>>();

	constructor(cb: (entries: unknown[], observer: IntersectionObserverStub) => void, options?: { delay?: number }) {
		this.cb = cb;
		// Honor Chrome's IntersectionObserver v2 `delay` (e.g. 100ms) so fast solves don't trip sub-delay spoof checks.
		this.delay_ms = Math.max(0, Number(options?.delay) || 0);
	}

	observe(target: unknown): void {
		const rect = { top: 8, left: 8, right: 1504, bottom: 8, width: 1496, height: 0, x: 8, y: 8 };
		const root_rect = { top: 0, left: 0, right: 1512, bottom: 982, width: 1512, height: 982, x: 0, y: 0 };
		const timer = setTimeout(() => {
			this.pending.delete(timer);
			try {
				this.cb([{ isVisible: false, isIntersecting: true, intersectionRatio: 1, target, time: performance.now(), boundingClientRect: rect, intersectionRect: rect, rootBounds: root_rect }], this);
			} catch { /* callback error */ }
		}, this.delay_ms);
		if (typeof timer === 'object' && 'unref' in timer) timer.unref();
		this.pending.add(timer);
	}

	unobserve(): void { this.disconnect(); }

	disconnect(): void {
		for (const timer of this.pending) clearTimeout(timer);
		this.pending.clear();
	}

	takeRecords(): unknown[] { return []; }
}

class PerformanceObserverStub {
	observe(): void { /* noop */ }
	disconnect(): void { /* noop */ }
	takeRecords(): unknown[] { return []; }
}

class ViewTransitionTypeSetStub extends Set<string> {}

const BUILT_CHROME_CTORS: Record<string, unknown> = {
	ViewTransitionTypeSet: ViewTransitionTypeSetStub,
	Permissions: PermissionsStub,
	IntersectionObserver: IntersectionObserverStub,
	PerformanceNavigationTiming: PerformanceNavigationTimingStub,
	PerformanceObserver: PerformanceObserverStub,
	...Object.fromEntries(CHROME_IDL_STUBS.map(([name, props]) => [name, make_idl_stub(name, props)]))
};

const JSDOM_CHROME_STUB_SYM = Symbol.for('jsdom.chromeStub');

function install_chrome_ctors(target: Record<string, unknown>): void {
	for (const [name, ctor] of Object.entries(BUILT_CHROME_CTORS)) {
		const cur = target[name] as Record<symbol, unknown> | undefined;
		if (!cur || cur[JSDOM_CHROME_STUB_SYM]) define_value(target, name, ctor);
	}
}

function make_nav_timing(): PerformanceNavigationTimingStub {
	const t = Date.now();
	return Object.assign(Object.create(PerformanceNavigationTimingStub.prototype) as PerformanceNavigationTimingStub, {
		name: 'https://www.youtube.com/', entryType: 'navigation', initiatorType: 'navigation', startTime: 0, duration: 500,
		fetchStart: 0.1, domainLookupStart: 0.3, domainLookupEnd: 0.3, connectStart: 0.3, secureConnectionStart: 0,
		connectEnd: 0.3, requestStart: 0.3, responseStart: 4.2, responseEnd: 4.5, transferSize: 300,
		encodedBodySize: 250, decodedBodySize: 250, workerStart: 0, redirectStart: 0, redirectEnd: 0,
		unloadEventStart: 0, unloadEventEnd: 0, domInteractive: 8, domContentLoadedEventStart: 8.5,
		domContentLoadedEventEnd: 8.6, domComplete: 9, loadEventStart: 9, loadEventEnd: 9.5,
		type: 'navigate', redirectCount: 0, serverTiming: [],
		navigationStart: t, domLoading: 5, toJSON: () => ({})
	});
}

// Tracks stub functions and JSDOM window/history references installed on globalThis so repeated
// harden_environment() calls for new JSDOM instances refresh them instead of keeping stale realms.
const bg_stubs = new WeakSet<object>();

const NAVIGATOR_PROTO_PREFIX = [
	'vendorSub', 'productSub', 'vendor', 'maxTouchPoints', 'scheduling', 'userActivation', 'geolocation', 'doNotTrack',
	'plugins', 'mimeTypes', 'pdfViewerEnabled', 'webkitTemporaryStorage', 'webkitPersistentStorage', 'hardwareConcurrency',
	'cookieEnabled', 'appCodeName', 'appName', 'appVersion', 'platform', 'product', 'userAgent', 'language', 'languages',
	'onLine', 'webdriver'
];

function reorder_proto_keys(proto: object, prefix: string[]): void {
	const descs = Object.getOwnPropertyDescriptors(proto);
	const ordered = [...prefix, ...Object.keys(descs).filter(k => k !== 'constructor' && !prefix.includes(k)), 'constructor'];
	for (const k of Object.keys(descs)) {
		if (descs[k].configurable) Reflect.deleteProperty(proto, k);
	}
	for (const k of ordered) {
		const d = descs[k];
		if (d?.configurable) {
			try { Object.defineProperty(proto, k, d); } catch { /* ignore */ }
		}
	}
}

function patch_realm_protos(realm: Record<string, unknown>, main_nav?: object, shared_plugins?: { plugins: object; mimeTypes: object }): { plugins: object; mimeTypes: object } {
	const plugin_surface = realm.PluginArray ? build_plugins_surface(realm) : (shared_plugins ?? DEFAULT_PLUGIN_SURFACE);
	const nav_ctor = realm.Navigator as (new () => object) | undefined;
	const nav_proto = nav_ctor?.prototype as object | undefined;
	if (nav_proto) {
		const is_nav_receiver = (self: unknown): boolean => {
			if (self === null || typeof self !== 'object' || self === nav_proto) return false;
			if (main_nav && self === main_nav) return true;
			if (typeof nav_ctor === 'function' && self instanceof nav_ctor) return true;
			return (self as { constructor?: { name?: string } }).constructor?.name === 'Navigator';
		};
		const nav_extra: Record<string, unknown> = {
			productSub: '20030107', geolocation: undefined, webkitTemporaryStorage: undefined, webkitPersistentStorage: undefined,
			cookieEnabled: true, appCodeName: 'Mozilla', appName: 'Netscape', product: 'Gecko', onLine: true
		};
		for (const [key, value] of Object.entries(nav_extra)) if (!(key in nav_proto)) define(nav_proto, key, value, is_nav_receiver);
		for (const [key, value] of Object.entries(NAVIGATOR_OVERRIDES)) {
			const v = key === 'plugins' ? plugin_surface.plugins : key === 'mimeTypes' ? plugin_surface.mimeTypes : value;
			define(nav_proto, key, v, is_nav_receiver);
		}
		reorder_proto_keys(nav_proto, NAVIGATOR_PROTO_PREFIX);
	}
	const input_event_proto = (realm.InputEvent as { prototype?: object } | undefined)?.prototype;
	if (input_event_proto) {
		if (!('dataTransfer' in input_event_proto)) define(input_event_proto, 'dataTransfer', null);
		if (!('getTargetRanges' in input_event_proto)) define_value(input_event_proto, 'getTargetRanges', native_fn('getTargetRanges', () => []));
		reorder_proto_keys(input_event_proto, ['data', 'isComposing', 'inputType', 'dataTransfer', 'getTargetRanges']);
	}
	return plugin_surface;
}

export function harden_environment(win: typeof globalThis): void {
	const g = win as unknown as Record<string, unknown>;
	// W = dom.window (window.window) if available, else globalThis. The VM resolves `window.X` via W
	// and bare globals (`screen`, `devicePixelRatio`, `parent`, ...) via `win` (`globalThis`).
	const W = (g.window ?? g) as Record<string, unknown>;
	const targets = W === g ? [g] : [g, W];

	const nav = (W.navigator ?? g.navigator) as object | undefined;
	// Patch W.Navigator.prototype, g.Navigator.prototype (Node 22 exposes its own global Navigator),
	// and InputEvent.prototype so bare/window/iframe property order and receiver checks match Chrome.
	if (W.Navigator || g.Navigator) {
		const w_plugins = patch_realm_protos(W, nav);
		if (g !== W && g.Navigator !== W.Navigator) patch_realm_protos(g, nav, w_plugins);
	} else if (nav) {
		for (const [key, value] of Object.entries(NAVIGATOR_OVERRIDES)) define(nav, key, value);
	}
	if (nav) define(win, 'navigator', nav);

	const screen_obj = (W.screen ?? g.screen) as object | undefined;
	if (screen_obj) {
		for (const [key, value] of Object.entries(SCREEN_OVERRIDES)) define(screen_obj, key, value);
		define(win, 'screen', screen_obj);
	}

	// Patch both globalThis.performance (bare `performance` in VM bytecode) and dom.window.performance
	// (`window.performance` via the interpreter's hU init). Node's native getEntriesByType('navigation')
	// returns [], causing an index-0 TypeError → failure code 72 in buf 200.
	const nav_timing_stub = native_fn('getEntriesByType', (type: string): object[] => type === 'navigation' ? [make_nav_timing()] : []);
	for (const perf_obj of [g.performance as object | undefined, W.performance as object | undefined]) {
		if (!perf_obj) continue;
		define(perf_obj, 'memory', PERFORMANCE_MEMORY);
		define(perf_obj, 'getEntriesByType', nav_timing_stub);
	}
	if (W !== g && g.performance && W.performance !== g.performance) define(W, 'performance', g.performance);
	const loc = (W.location ?? g.location) as object | undefined;
	if (loc) define(loc, 'ancestorOrigins', ANCESTOR_ORIGINS);

	const doc = (W.document ?? g.document) as Record<string, unknown> | undefined;
	if (doc) {
		define(doc, 'hidden', false);
		define(doc, 'visibilityState', 'visible');
		define(doc, 'webdriver', undefined);
		define_value(doc, 'hasFocus', native_fn('hasFocus', () => true));
	}

	// In Chrome, bare `self === parent === top === frames === window === globalThis`.
	// Since VM code binds `b = this` (`globalThis`), point `self`/`parent`/`top`/`frames` on `win` to `win`.
	for (const key of ['self', 'parent', 'top', 'frames'] as const) {
		if (!(key in win) || g[key] !== win) define(win, key, win);
	}
	const hist = (W.history ?? g.history) as { length?: number; pushState?: (data: unknown, unused: string, url?: string) => void } | undefined;
	if (hist && typeof hist.length === 'number' && hist.length < 2 && typeof hist.pushState === 'function') {
		try { hist.pushState(null, '', (W.location as { href?: string } | undefined)?.href ?? undefined); } catch { /* ignore */ }
	}
	if (W !== g) {
		if (W.history && (!('history' in win) || bg_stubs.has(g.history as object))) {
			bg_stubs.add(W.history as object);
			define(win, 'history', W.history);
		}
	}
	const bar_prop = { visible: true };
	const match_media_stub = native_fn('matchMedia', (query: string) => ({
		matches: query.includes('fine') || query.includes('hover: hover'),
		media: query,
		onchange: null,
		addListener: () => undefined,
		removeListener: () => undefined,
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
		dispatchEvent: () => false
	}));
	let next_timer_id = 1;
	const pending_timers = new Map<number, ReturnType<typeof setTimeout>>();
	const schedule_cb = (delay_ms: number, run: () => void): number => {
		const id = next_timer_id++;
		const timer = setTimeout(() => {
			pending_timers.delete(id);
			if (g.window !== W) return;
			run();
		}, delay_ms);
		pending_timers.set(id, timer);
		return id;
	};
	const cancel_cb = (id: number): void => {
		const timer = pending_timers.get(id);
		if (timer !== undefined) { clearTimeout(timer); pending_timers.delete(id); }
	};
	const raf_stub = native_fn('requestAnimationFrame', (cb: (ts: number) => void) => schedule_cb(16, () => cb((W.performance as { now: () => number } | undefined)?.now() ?? performance.now())));
	const caf_stub = native_fn('cancelAnimationFrame', cancel_cb);
	const ric_stub = native_fn('requestIdleCallback', (cb: (d: { timeRemaining: () => number; didTimeout: boolean }) => void) => schedule_cb(0, () => cb({ timeRemaining: () => 50, didTimeout: false })));
	const cic_stub = native_fn('cancelIdleCallback', cancel_cb);
	for (const s of [match_media_stub, raf_stub, caf_stub, ric_stub, cic_stub]) bg_stubs.add(s);
	const needs_stub = (t: Record<string, unknown>, key: string): boolean => !t[key] || bg_stubs.has(t[key] as object);

	// Viewport/display, bar properties, and Chrome APIs — installed on globalThis, dom.window, and iframe.contentWindow.
	// Note `isSecureContext` on bare globalThis is required for the VM's buf-200 success path.
	const patch_window_surface = (t: Record<string, unknown>): void => {
		if (!('opener' in t)) define(t, 'opener', null);
		if (!t.isSecureContext) define(t, 'isSecureContext', true);
		for (const bar of ['menubar', 'toolbar', 'locationbar', 'statusbar', 'personalbar', 'scrollbars']) {
			if (!(bar in t) || t[bar] === undefined) define(t, bar, bar_prop);
		}
		define(t, 'devicePixelRatio', 2);
		define(t, 'innerWidth', 1200);
		define(t, 'innerHeight', 792);
		define(t, 'outerWidth', 1200);
		define(t, 'outerHeight', 879);
		define(t, 'screenX', 22);
		define(t, 'screenY', 55);
		define(t, 'screenLeft', 22);
		define(t, 'screenTop', 55);
		define(t, 'scrollX', 0);
		define(t, 'scrollY', 0);
		if (W.chrome && t !== W && t.chrome !== W.chrome) {
			try { Object.defineProperty(t, 'chrome', { value: W.chrome, writable: true, enumerable: true, configurable: true }); } catch { /* ignore */ }
		}
		if (needs_stub(t, 'matchMedia')) define_value(t, 'matchMedia', match_media_stub);
		if (needs_stub(t, 'requestAnimationFrame')) define_value(t, 'requestAnimationFrame', raf_stub);
		if (needs_stub(t, 'cancelAnimationFrame')) define_value(t, 'cancelAnimationFrame', caf_stub);
		if (needs_stub(t, 'requestIdleCallback')) define_value(t, 'requestIdleCallback', ric_stub);
		if (needs_stub(t, 'cancelIdleCallback')) define_value(t, 'cancelIdleCallback', cic_stub);
		install_chrome_ctors(t);
	};

	for (const t of targets) patch_window_surface(t);

	// Propagate Chrome surface & WebIDL prototypes onto same-origin iframe.contentWindow realms.
	const patched_realms = new WeakSet<object>();
	const iframe_ctor = W.HTMLIFrameElement as { prototype?: object } | undefined;
	if (iframe_ctor?.prototype) {
		const cw_desc = Object.getOwnPropertyDescriptor(iframe_ctor.prototype, 'contentWindow') as { get?: (this: unknown) => unknown } | undefined;
		if (cw_desc?.get && !(cw_desc.get as { __bg_patched?: boolean }).__bg_patched) {
			const orig_cw_get = cw_desc.get;
			const patched_cw_get = function (this: unknown): unknown {
				const cw = orig_cw_get.call(this) as Record<string, unknown> | null;
				if (cw && typeof cw === 'object' && !patched_realms.has(cw)) {
					patched_realms.add(cw);
					try {
						patch_window_surface(cw);
						patch_realm_protos(cw, cw.navigator as object | undefined);
					} catch { /* cross-origin */ }
				}
				return cw;
			};
			(patched_cw_get as { __bg_patched?: boolean }).__bg_patched = true;
			try { Object.defineProperty(iframe_ctor.prototype, 'contentWindow', { get: patched_cw_get, configurable: true }); } catch { /* ignore */ }
		}
	}

	// Chrome-specific element prototype properties — accessed after constructors are hoisted so the
	// prototype objects are reachable as globals.
	const patch_proto = (ctor: unknown, props: Record<string, unknown>) => {
		if (typeof ctor !== 'function') return;
		const proto = (ctor as { prototype?: object }).prototype;
		if (!proto) return;
		for (const [k, v] of Object.entries(props)) if (!(k in proto)) define(proto, k, v);
	};

	patch_proto(W.HTMLAnchorElement, { ping: '' });
	patch_proto(W.HTMLVideoElement, { requestVideoFrameCallback: native_fn('requestVideoFrameCallback', (_cb: unknown) => 0), cancelVideoFrameCallback: native_fn('cancelVideoFrameCallback', (_id: number) => undefined), getVideoPlaybackQuality: native_fn('getVideoPlaybackQuality', () => ({ corruptedVideoFrames: 0, creationTime: 0, droppedVideoFrames: 0, totalVideoFrames: 0 })) });
	patch_proto(W.HTMLImageElement, { fetchPriority: 'auto' });
	patch_proto(W.HTMLScriptElement, { fetchPriority: 'auto' });
}
