import { JSDOM, VirtualConsole } from "jsdom";
import { BotGuardClient } from "bgutils-js/botguard";
import { USER_AGENT } from "bgutils-js/utils";

{
	const wasmUnsupported = async () =>
		Promise.reject(new Error("WebAssembly not available"));
	const wasmUnsupportedSync = () => {
		throw new Error("WebAssembly not available");
	};
	globalThis.WebAssembly = {
		instantiate: wasmUnsupported,
		instantiateStreaming: wasmUnsupported,
		compile: wasmUnsupported,
		compileStreaming: wasmUnsupported,
		validate: () => false,
		Module: wasmUnsupportedSync,
		Instance: wasmUnsupportedSync,
		Memory: wasmUnsupportedSync,
		Table: wasmUnsupportedSync,
		Global: wasmUnsupportedSync,
		Tag: wasmUnsupportedSync,
		Exception: wasmUnsupportedSync,
	};
}

const WEB_RESPONSE_CHANNEL = "BOTGUARD_WEB_RESPONSE";
const WEB_PO_SIGNAL_OUTPUT_CHANNEL = "BOTGUARD_WEB_PO_SIGNAL_OUTPUT";
const WEB_PO_MINT_CHANNEL = "BOTGUARD_WEB_PO_MINT";
const INNER_KEY_CHANNEL = "BOTGUARD_INNER_KEY";
const SNAPSHOT_TIMEOUT_MS = 10_000;
const PROBE_BINDING = "KEYEXTRACT_0";

function create_lock() {
	let tail = Promise.resolve();
	return (task) => {
		const run = tail.then(task);
		tail = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	};
}
const with_vm_lock = create_lock();

const handles = new Map();
let handle_counter = 0;

function store_handle(fn) {
	const handle = ++handle_counter;
	handles.set(handle, fn);
	return handle;
}

function get_handle(handle) {
	const fn = handles.get(handle);
	if (typeof fn !== "function")
		throw new Error(`BotGuard handle ${handle} is not available`);
	return fn;
}

function track_ytcfg_reads(ytcfg, reads) {
	return new Proxy(ytcfg, {
		get(target, prop) {
			if (typeof prop === "string") reads.add(prop);
			return target[prop];
		},
		ownKeys(target) {
			reads.add("<enumerate>");
			return Reflect.ownKeys(target);
		},
		getOwnPropertyDescriptor(target, prop) {
			if (typeof prop === "string") reads.add(prop);
			return Reflect.getOwnPropertyDescriptor(target, prop);
		},
	});
}

async function setup_environment(ytcfg, ytcfg_reads) {
	const dom = new JSDOM(
		'<!DOCTYPE html><html lang="en"><head><title></title></head><body></body></html>',
		{
			url: "https://www.youtube.com",
			referrer: "https://www.youtube.com/",
			userAgent: USER_AGENT,
			resources: "usable",
			runScripts: "dangerously",
			virtualConsole: new VirtualConsole(),
		},
	);

	if (ytcfg)
		dom.window.yt = {
			config_: ytcfg_reads
				? track_ytcfg_reads(ytcfg, ytcfg_reads)
				: ytcfg,
		};

	Object.assign(globalThis, {
		...(ytcfg ? { yt: dom.window.yt } : {}),
		window: dom.window,
		document: dom.window.document,
		location: dom.window.location,
		origin: dom.window.origin,
	});

	if (!("navigator" in globalThis)) {
		Object.defineProperty(globalThis, "navigator", {
			value: dom.window.navigator,
		});
	}

	Object.defineProperty(
		dom.window.HTMLCanvasElement.prototype,
		"getContext",
		{ value: () => null, writable: true },
	);

	harden_environment(dom.window);

	if (dom.window.document.readyState !== "complete") {
		await new Promise((resolve) =>
			dom.window.addEventListener("load", resolve, { once: true }),
		);
	}
}

// Mirrors harden_environment.node.ts: makes the VM see a real desktop Chrome instead of headless Node.
const CHROME_USER_AGENT =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
function harden_environment(window) {
	const define = (target, key, value) => {
		try {
			Object.defineProperty(target, key, {
				get: () => value,
				configurable: true,
			});
		} catch {}
	};
	const nav_overrides = {
		userAgent: CHROME_USER_AGENT,
		appVersion: CHROME_USER_AGENT.replace("Mozilla/", ""),
		platform: "MacIntel",
		vendor: "Google Inc.",
		vendorSub: "",
		deviceMemory: 8,
		hardwareConcurrency: 8,
		language: "en-US",
		languages: ["en-US", "en"],
		webdriver: false,
		maxTouchPoints: 0,
		pdfViewerEnabled: true,
		doNotTrack: null,
		plugins: {
			length: 0,
			item: () => null,
			namedItem: () => null,
			refresh: () => undefined,
		},
		connection: {
			effectiveType: "4g",
			rtt: 0,
			downlink: 10,
			saveData: false,
			type: "wifi",
			onchange: null,
		},
		mediaDevices: {
			ondevicechange: null,
			enumerateDevices: () => Promise.resolve([]),
			getSupportedConstraints: () => ({}),
		},
		keyboard: {
			getLayoutMap: () => Promise.resolve(new Map()),
			lock: () => Promise.resolve(),
			unlock: () => undefined,
		},
		gpu: {
			requestAdapter: () => Promise.resolve(null),
			getPreferredCanvasFormat: () => "bgra8unorm",
			wgslLanguageFeatures: { size: 0 },
		},
		userActivation: { isActive: true, hasBeenActive: true },
	};
	for (const [k, v] of Object.entries(nav_overrides))
		define(window.navigator, k, v);
	const screen_overrides = {
		width: 1512,
		height: 982,
		availWidth: 1512,
		availHeight: 944,
		colorDepth: 24,
		pixelDepth: 24,
		availLeft: 0,
		availTop: 0,
	};
	if (window.screen)
		for (const [k, v] of Object.entries(screen_overrides))
			define(window.screen, k, v);
	if (window.performance)
		define(window.performance, "memory", {
			jsHeapSizeLimit: 3760000000,
			totalJSHeapSize: 10000000,
			usedJSHeapSize: 10000000,
		});
	if (window.location)
		define(window.location, "ancestorOrigins", {
			length: 0,
			item: () => null,
			contains: () => false,
		});
	define(window.document, "hidden", false);
	define(window.document, "visibilityState", "visible");
	try {
		window.document.hasFocus = () => true;
	} catch {}
	define(globalThis, "navigator", window.navigator);
	define(globalThis, "screen", window.screen);
}

// Mirrors capture_env.node.ts: records the environment values the VM reads into the snapshot body, by
// wrapping the host objects in transparent logging Proxies. Build-independent; returns { reads, restore }.
function install_env_capture(win) {
	const reads = {};
	const record = (cat, key, value) => {
		reads[cat] = reads[cat] || {};
		if (reads[cat][key] !== undefined) return;
		try {
			reads[cat][key] =
				typeof value === "function"
					? "[fn]"
					: value && typeof value === "object"
						? JSON.stringify(value).slice(0, 200)
						: value;
		} catch {
			reads[cat][key] = "[unserializable]";
		}
	};
	const wrap = (target, cat) =>
		new Proxy(target, {
			get(object, prop) {
				const v = Reflect.get(object, prop, object);
				if (typeof prop === "string") record(cat, prop, v);
				return typeof v === "function" ? v.bind(object) : v;
			},
		});
	const window = win;
	const originals = [];
	const override = (target, key, descriptor) => {
		try {
			originals.push({
				target,
				key,
				descriptor: Object.getOwnPropertyDescriptor(target, key),
			});
			Object.defineProperty(target, key, descriptor);
		} catch {}
	};
	for (const name of [
		"navigator",
		"screen",
		"document",
		"performance",
		"location",
		"history",
	]) {
		const object = window[name];
		if (!object || typeof object !== "object") continue;
		const wrapped = wrap(object, name);
		override(win, name, { get: () => wrapped, configurable: true });
		if (name === "navigator")
			override(globalThis, "navigator", {
				get: () => wrapped,
				configurable: true,
			});
	}
	for (const prop of [
		"innerWidth",
		"innerHeight",
		"outerWidth",
		"outerHeight",
		"devicePixelRatio",
		"screenX",
		"screenY",
		"name",
		"crossOriginIsolated",
	]) {
		const d =
			Object.getOwnPropertyDescriptor(Object.getPrototypeOf(win), prop) ||
			Object.getOwnPropertyDescriptor(win, prop);
		const g = d && d.get;
		override(win, prop, {
			get() {
				const v = g ? g.call(win) : window[prop];
				record("window", prop, v);
				return v;
			},
			configurable: true,
		});
	}
	const resolved = Intl.DateTimeFormat.prototype.resolvedOptions;
	Intl.DateTimeFormat.prototype.resolvedOptions = function () {
		const o = resolved.call(this);
		record("intl", "timeZone", o.timeZone);
		record("intl", "locale", o.locale);
		return o;
	};
	const tzo = Date.prototype.getTimezoneOffset;
	Date.prototype.getTimezoneOffset = function () {
		const v = tzo.call(this);
		record("date", "getTimezoneOffset", v);
		return v;
	};
	return {
		reads,
		restore: () => {
			Intl.DateTimeFormat.prototype.resolvedOptions = resolved;
			Date.prototype.getTimezoneOffset = tzo;
			for (const { target, key, descriptor } of originals.reverse()) {
				try {
					if (descriptor)
						Object.defineProperty(target, key, descriptor);
					else delete target[key];
				} catch {}
			}
		},
	};
}

async function web_response({
	interpreter_javascript,
	program,
	global_name,
	ytcfg,
	content_binding,
	web_po,
	diagnostics,
	capture_env,
}) {
	// diagnostics mirrors botguard_solver_config.deep_diagnostics: ytcfg read tracking and env capture are off unless asked for.
	const ytcfg_reads = diagnostics && web_po ? new Set() : undefined;
	await setup_environment(ytcfg, ytcfg_reads);

	const env_capture =
		ytcfg_reads && capture_env
			? install_env_capture(globalThis)
			: undefined;

	new Function(interpreter_javascript)();

	const botguard = await BotGuardClient.create({
		program,
		globalName: global_name,
		globalObject: globalThis,
	});

	if (!web_po) {
		return {
			botguard_response: await botguard.snapshot(
				{ contentBinding: content_binding },
				SNAPSHOT_TIMEOUT_MS,
			),
		};
	}

	const web_po_signal_output = [];
	const botguard_response = await botguard.snapshot(
		{ webPoSignalOutput: web_po_signal_output },
		SNAPSHOT_TIMEOUT_MS,
	);

	handles.clear();
	const get_minter = web_po_signal_output[0];
	let env_reads;
	if (env_capture) {
		env_reads = env_capture.reads;
		env_capture.restore();
	}
	return {
		botguard_response,
		minter_handle: get_minter ? store_handle(get_minter) : undefined,
		ytcfg_reads: ytcfg_reads ? [...ytcfg_reads] : undefined,
		env_reads,
	};
}

async function web_po_signal_output({ minter_handle, integrity_token }) {
	const mint_callback = await get_handle(minter_handle)(
		new Uint8Array(integrity_token),
	);
	if (typeof mint_callback !== "function") throw new Error("APF:Failed");
	return store_handle(mint_callback);
}

async function web_po_mint({ mint_handle, content_binding }) {
	const minted = await get_handle(mint_handle)(
		new Uint8Array(content_binding),
	);
	return minted instanceof Uint8Array ? Array.from(minted) : null;
}

function xtea_block(cipher, v0, v1) {
	const { key, delta, rounds } = cipher;
	let V = v0 >>> 0,
		a = v1 >>> 0;
	const stop = (delta * rounds) >>> 0;
	for (let r = 0; r !== stop; r = (r + delta) >>> 0) {
		V = (V + ((((a << 4) ^ (a >>> 5)) + a) ^ (r + key[r & 3]))) >>> 0;
		a =
			(a +
				((((V << 4) ^ (V >>> 5)) + V) ^
					(r + delta + key[((r + delta) >>> 11) & 3]))) >>>
			0;
	}
	return [
		(V >>> 24) & 255,
		(V >> 16) & 255,
		(V >> 8) & 255,
		V & 255,
		(a >>> 24) & 255,
		(a >> 16) & 255,
		(a >> 8) & 255,
		a & 255,
	];
}

function read_u32_be(bytes, offset) {
	return (
		(((bytes[offset] ?? 0) << 24) |
			((bytes[offset + 1] ?? 0) << 16) |
			((bytes[offset + 2] ?? 0) << 8) |
			(bytes[offset + 3] ?? 0)) >>>
		0
	);
}

function cfb_decrypt(cipher, iv, ciphertext) {
	const feedback = new Uint8Array(iv.length + ciphertext.length);
	feedback.set(iv, 0);
	feedback.set(ciphertext, iv.length);
	const out = new Uint8Array(ciphertext.length);
	let keystream = [];
	for (let i = 0; i < ciphertext.length; i++) {
		if ((i & 7) === 0)
			keystream = xtea_block(
				cipher,
				read_u32_be(feedback, iv.length + i - 8),
				read_u32_be(feedback, iv.length + i - 4),
			);
		out[i] = ciphertext[i] ^ keystream[i & 7];
	}
	return out;
}

function outer_parse(token) {
	if (token[0] !== 0x32) return undefined;
	let offset = 1,
		length = 0,
		shift = 0,
		byte = 0;
	do {
		byte = token[offset++];
		length += (byte & 0x7f) * 2 ** shift;
		shift += 7;
	} while (byte & 0x80 && offset < token.length);
	const payload = token.subarray(offset, offset + length);
	if (payload.length < 10) return undefined;
	const outer_key = payload.subarray(0, 8);
	const it_length =
		((payload[8] ^ outer_key[0]) << 8) | (payload[9] ^ outer_key[1]);
	const cipher_start = 8 + 2 + it_length;
	if (cipher_start > payload.length) return undefined;
	return {
		outer_key: outer_key.slice(),
		ciphertext: payload.subarray(cipher_start).slice(),
	};
}

function scan_candidates(sources) {
	const seen = new Set();
	const out = [];
	const array_re = /\[(?:\s*-?\d+\s*,){5,}\s*-?\d+\s*\]/g;
	for (const source of sources) {
		for (const match of source.match(array_re) ?? []) {
			const nums = match
				.slice(1, -1)
				.split(",")
				.map((s) => Number(s.trim()));
			if (nums.length < 6 || nums.some((n) => !Number.isFinite(n)))
				continue;
			const delta = nums[4],
				stop = nums[5];
			if (delta <= 0x100000 || stop <= 0 || stop % delta !== 0) continue;
			const rounds = stop / delta;
			if (rounds < 8 || rounds > 64 || !Number.isInteger(rounds))
				continue;
			const sig = nums.slice(0, 6).join(",");
			if (seen.has(sig)) continue;
			seen.add(sig);
			out.push({ key: nums.slice(0, 4), delta, rounds });
		}
	}
	return out;
}

async function extract_inner_key({
	interpreter_javascript,
	program,
	global_name,
}) {
	let inspector;
	try {
		inspector = await import("node:inspector");
	} catch {
		return null;
	}
	const session = new inspector.Session();
	const saved = {
		window: globalThis.window,
		document: globalThis.document,
		location: globalThis.location,
		origin: globalThis.origin,
		yt: globalThis.yt,
	};
	try {
		session.connect();
		const post = (method, params) =>
			new Promise((resolve, reject) =>
				session.post(method, params, (err, result) =>
					err ? reject(err) : resolve(result),
				),
			);
		const script_ids = [];
		let collecting = false;
		session.on("Debugger.scriptParsed", (msg) => {
			if (collecting && msg.params.url === "")
				script_ids.push(msg.params.scriptId);
		});
		await post("Debugger.enable");

		const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", {
			url: "https://www.youtube.com/",
			runScripts: "dangerously",
		});
		Object.assign(globalThis, {
			window: dom.window,
			document: dom.window.document,
			location: dom.window.location,
			origin: dom.window.origin,
		});
		try {
			Object.defineProperty(globalThis, "navigator", {
				value: dom.window.navigator,
				configurable: true,
			});
		} catch {}
		for (const k of [
			"addEventListener",
			"removeEventListener",
			"dispatchEvent",
		])
			globalThis[k] = dom.window[k].bind(dom.window);
		globalThis.yt = { config_: { EVENT_ID: "EXTRACT" } };

		collecting = true;
		new Function(interpreter_javascript)();
		const vm = globalThis[global_name];
		if (!vm) {
			Object.assign(globalThis, saved);
			return null;
		}

		const snapshot = await new Promise((resolve, reject) => {
			vm.a(
				program,
				(a) => resolve(a),
				true,
				undefined,
				() => {},
				[[], []],
			);
			setTimeout(() => reject(new Error("timeout")), SNAPSHOT_TIMEOUT_MS);
		});
		const signal_output = [];
		await new Promise((resolve) =>
			snapshot(
				() => resolve(),
				[undefined, undefined, signal_output, undefined],
			),
		);
		await new Promise((resolve) => setTimeout(resolve, 300));
		const get_minter = signal_output[0];
		if (typeof get_minter !== "function") {
			Object.assign(globalThis, saved);
			return null;
		}

		const mint = await get_minter(new Uint8Array(64).fill(0x41));
		const token = Uint8Array.from(
			await mint(new TextEncoder().encode(PROBE_BINDING)),
		);
		Object.assign(globalThis, saved);

		collecting = false;
		const sources = [];
		for (const script_id of script_ids) {
			const res = await post("Debugger.getScriptSource", {
				scriptId: script_id,
			}).catch(() => undefined);
			if (res?.scriptSource) sources.push(res.scriptSource);
		}

		const parsed = outer_parse(token);
		if (!parsed) return null;
		for (const candidate of scan_candidates(sources)) {
			const plain = cfb_decrypt(
				candidate,
				parsed.outer_key,
				parsed.ciphertext,
			);
			if (new TextDecoder().decode(plain.subarray(2)) === PROBE_BINDING)
				return candidate;
		}
		return null;
	} catch {
		Object.assign(globalThis, saved);
		return null;
	} finally {
		try {
			session.disconnect();
		} catch {}
	}
}

function respond(rn_bridge, channel, handler) {
	rn_bridge.channel.on(channel, async ({ request_id, ...payload }) => {
		try {
			rn_bridge.channel.post(channel, {
				request_id,
				result: await handler(payload),
			});
		} catch (error) {
			rn_bridge.channel.post(channel, {
				request_id,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	});
}

function warm_up() {
	try {
		const dom = new JSDOM(
			"<!DOCTYPE html><html><head><script>0</script></head><body></body></html>",
			{ url: "https://www.youtube.com", runScripts: "dangerously" },
		);
		dom.window.close();
	} catch {}
}

export function register_botguard_solver(rn_bridge) {
	respond(rn_bridge, WEB_RESPONSE_CHANNEL, (payload) =>
		with_vm_lock(() => web_response(payload)),
	);
	respond(rn_bridge, WEB_PO_SIGNAL_OUTPUT_CHANNEL, web_po_signal_output);
	respond(rn_bridge, WEB_PO_MINT_CHANNEL, web_po_mint);
	respond(rn_bridge, INNER_KEY_CHANNEL, (payload) =>
		with_vm_lock(() => extract_inner_key(payload)),
	);
	warm_up();
}
