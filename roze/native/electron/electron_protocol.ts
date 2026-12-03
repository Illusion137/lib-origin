export const ELECTRON_NATIVE_BRIDGE_KEY = '__roze_electron_native__';

export const ElectronNativeChannel = {
	INVOKE: 'roze-native:invoke',
	INVOKE_SYNC: 'roze-native:invoke-sync',
	CALLBACK_RESULT: 'roze-native:callback-result',
	RELEASE: 'roze-native:release',
	EVENT: 'roze-native:event'
} as const;

const WIRE_TAG = '__roze_native_wire__';

type WireTagged
	= | { [WIRE_TAG]: 'function'; id: number }
		| { [WIRE_TAG]: 'promise'; id: number }
		| { [WIRE_TAG]: 'buffer'; bytes: Uint8Array }
		| { [WIRE_TAG]: 'error'; name: string; message: string; stack?: string };

export type ElectronNativeRequest
	= | { kind: 'describe'; module: string }
		| { kind: 'call'; module: string; method: string; args: unknown[] }
		| { kind: 'call_handle'; handle: number; args: unknown[] };

export type ElectronNativeResponse
	= | { ok: true; value: unknown }
		| { ok: false; error: unknown };

export interface ElectronNativeDescription {
	methods: string[];
	values: Record<string, unknown>;
}

export type ElectronNativeEvent
	= | { kind: 'callback'; callback_id: number; call_id: number; args: unknown[] }
		| { kind: 'settle'; promise_id: number; response: ElectronNativeResponse }
		| { kind: 'release'; callback_id: number };

export interface ElectronNativeCallbackResult {
	call_id: number;
	response: ElectronNativeResponse;
}

export interface ElectronNativeBridge {
	invoke: (request: ElectronNativeRequest) => Promise<ElectronNativeResponse>;
	invoke_sync: (request: ElectronNativeRequest) => ElectronNativeResponse;
	send_callback_result: (result: ElectronNativeCallbackResult) => void;
	release: (handles: number[]) => void;
	on_event: (listener: (event: ElectronNativeEvent) => void) => void;
}

export interface WireCodec {
	encode_function: (fn: (...args: unknown[]) => unknown) => number;
	encode_promise: (promise: Promise<unknown>) => number;
	decode_function: (id: number) => (...args: unknown[]) => unknown;
	decode_promise: (id: number) => Promise<unknown>;
	is_buffer: (value: object) => boolean;
	to_buffer: (bytes: Uint8Array) => Uint8Array;
}

function is_passthrough_object(value: object): boolean {
	return ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof Date || value instanceof RegExp || value instanceof Map || value instanceof Set;
}

function is_wire_tagged(value: object): value is WireTagged {
	return WIRE_TAG in value;
}

export function encode_wire(value: unknown, codec: WireCodec, seen = new WeakMap<object, unknown>()): unknown {
	if (typeof value === 'function') return { [WIRE_TAG]: 'function', id: codec.encode_function(value as (...args: unknown[]) => unknown) };
	if (value === null || typeof value !== 'object') return value;
	if (value instanceof Promise) return { [WIRE_TAG]: 'promise', id: codec.encode_promise(value) };
	if (value instanceof Error) return { [WIRE_TAG]: 'error', name: value.name, message: value.message, stack: value.stack };
	if (codec.is_buffer(value)) {
		const view = value as Uint8Array;
		return { [WIRE_TAG]: 'buffer', bytes: new Uint8Array(view.buffer, view.byteOffset, view.byteLength) };
	}
	if (is_passthrough_object(value)) return value;
	const cached = seen.get(value);
	if (cached !== undefined) return cached;
	if (Array.isArray(value)) {
		const encoded: unknown[] = [];
		seen.set(value, encoded);
		for (const item of value) encoded.push(encode_wire(item, codec, seen));
		return encoded;
	}
	const encoded: Record<string, unknown> = {};
	seen.set(value, encoded);
	for (const key of Object.keys(value)) encoded[key] = encode_wire((value as Record<string, unknown>)[key], codec, seen);
	return encoded;
}

const error_constructors: Record<string, ErrorConstructor | undefined> = { TypeError, RangeError, SyntaxError, ReferenceError, EvalError, URIError };

function decode_tagged(value: WireTagged, codec: WireCodec): unknown {
	switch (value[WIRE_TAG]) {
		case 'function': return codec.decode_function(value.id);
		case 'promise': return codec.decode_promise(value.id);
		case 'buffer': return codec.to_buffer(value.bytes);
		case 'error': return Object.assign(new (error_constructors[value.name] ?? Error)(value.message), { name: value.name, stack: value.stack });
	}
}

export function decode_wire(value: unknown, codec: WireCodec, seen = new WeakMap<object, unknown>()): unknown {
	if (value === null || typeof value !== 'object') return value;
	if (is_wire_tagged(value)) return decode_tagged(value, codec);
	if (is_passthrough_object(value)) return value;
	const cached = seen.get(value);
	if (cached !== undefined) return cached;
	if (Array.isArray(value)) {
		const decoded: unknown[] = [];
		seen.set(value, decoded);
		for (const item of value) decoded.push(decode_wire(item, codec, seen));
		return decoded;
	}
	const decoded: Record<string, unknown> = {};
	seen.set(value, decoded);
	for (const key of Object.keys(value)) decoded[key] = decode_wire((value as Record<string, unknown>)[key], codec, seen);
	return decoded;
}
