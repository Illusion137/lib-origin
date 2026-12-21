// Node only (node:child_process): never import this from code bundled for React Native.
import { spawn as node_spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import type { Genius } from '@origin/genius/genius';
import { TransportCookieJar } from '@origin/genius/cookie_jar';

/**
 * A `Genius.GeniusFetch` that runs curl-impersonate (lexiforest/curl-impersonate v1.x/v2.x, its `curl-impersonate`
 * binary): BoringSSL with Chrome's whole TLS hello (GREASE, extension order, ALPS, certificate compression, ECH GREASE)
 * and Chrome's HTTP/2 SETTINGS, window and header order. genius.com's Cloudflare lets that through where it challenges
 * Node's own clients.
 *
 * One process per request, started with an argv array (never a shell). `--impersonate <target>` brings the profile's
 * own headers; the browser identity ones (user-agent, sec-ch-ua*, accept-encoding, accept-language) stay the
 * profile's so they match its TLS hello, the request-specific ones come from the caller, and a profile header the
 * caller didn't give (upgrade-insecure-requests, sec-fetch-user, cache-control on an API call) is removed.
 *
 * Cookies are this transport's: the jar's `cookie` header goes out with each request (curl's own cookie engine is not
 * used) and every response's Set-Cookie (redirect hops and errors included) is merged into it. Redirects are followed
 * here, not by curl, for that. Bodies are decoded by curl (`--compressed`), capped at `max_bytes`.
 */
export interface CurlTransportOptions {
	/** Path to the curl-impersonate binary, or a name looked up on PATH. Default `curl-impersonate`. */
	binary?: string;
	/** An `--impersonate` target the binary knows. Default `chrome154` (v2.4). */
	target?: string;
	/** Per request, connection included (curl `--max-time`; the process is killed shortly after). Default 20 s. */
	timeout_ms?: number;
	max_redirects?: number;
	/** Largest decoded body accepted; bigger ones fail the request. Default 8 MiB. */
	max_bytes?: number;
	/** Send the caller's user-agent / sec-ch-ua* / accept-encoding / accept-language instead of the profile's. */
	caller_identity_headers?: boolean;
	/** curl `--proxy`, e.g. `socks5h://user:pass@host:1080`, for when Cloudflare challenges this machine's own IP. */
	proxy?: string;
	/** Test seam. */
	spawn?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
}

export interface CurlTransport extends Genius.GeniusFetch {
	/** The cookies held now, as sent to `url`. */
	cookies(url: string): string;
	/** Drops every cookie. */
	reset(): void;
	/** `curl-impersonate --version`'s first line; rejects with the same clear error as a request when the binary is missing. */
	probe(): Promise<string>;
}

/** Headers the impersonation profile owns: sent as the profile has them so they agree with its TLS fingerprint. */
const IDENTITY_HEADERS = new Set(['user-agent', 'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform', 'accept-encoding', 'accept-language']);
/** Request-specific headers Chrome profiles add by default (a navigation's); removed unless the caller sends them. */
const PROFILE_REQUEST_HEADERS = ['upgrade-insecure-requests', 'accept', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-user', 'sec-fetch-dest', 'priority', 'cache-control'];
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** Precedes curl's `--write-out` on stderr, so error text before it can't be mistaken for it. */
const MARKER = '\n@@genius-curl@@';
const MAX_STDERR = 1 << 20;
const TOKEN = /^[!#$%&'*+.^_`|~0-9a-z-]+$/i;

export class CurlTransportError extends Error {
	constructor(message: string, readonly code: 'missing_binary' | 'timeout' | 'too_large' | 'curl' | 'bad_output') {
		super(message);
		this.name = 'CurlTransportError';
	}
}

interface RawResponse { status: number; headers: Record<string, string[]>; body: Buffer }

/** Status and headers from curl's `--write-out '%{http_code}\n%{header_json}'` after `MARKER` on stderr. */
export function parse_curl_trailer(stderr: string): { status: number; headers: Record<string, string[]>; errors: string } | null {
	const at = stderr.lastIndexOf(MARKER);
	if (at < 0) return null;
	const trailer = stderr.slice(at + MARKER.length);
	const nl = trailer.indexOf('\n');
	const status = Number(nl < 0 ? trailer : trailer.slice(0, nl));
	if (!Number.isInteger(status)) return null;
	let headers: Record<string, string[]> = {};
	if (nl >= 0 && trailer.slice(nl + 1).trim()) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(trailer.slice(nl + 1));
		} catch {
			return null;
		}
		if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
		headers = {};
		for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
			const values = (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string');
			headers[name.toLowerCase()] = (headers[name.toLowerCase()] ?? []).concat(values);
		}
	}
	return { status, headers, errors: stderr.slice(0, at).trim() };
}

/** The argv after the binary for one GET; throws on a header that could smuggle another line. */
export function curl_args(url: string, headers: readonly [string, string][], cookie: string, opts: { target: string; timeout_ms: number; max_bytes: number; caller_identity_headers: boolean; proxy?: string }): string[] {
	const u = new URL(url);
	if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new CurlTransportError(`not an http(s) URL: ${url}`, 'curl');
	const args = [
		'-q', '--silent', '--show-error',
		'--impersonate', opts.target, '--compressed',
		'--max-time', String(Math.max(1, Math.ceil(opts.timeout_ms / 1000))),
		'--max-filesize', String(opts.max_bytes),
		'--proto', '=https,http',
		'--output', '-',
		'--write-out', `%{stderr}${MARKER}%{http_code}\n%{header_json}`
	];
	if (opts.proxy) args.push('--proxy', opts.proxy);
	const given = new Set<string>();
	for (const [raw_name, value] of headers) {
		const name = raw_name.toLowerCase();
		if (name === 'cookie' || name.startsWith(':') || name === 'host') continue;
		if (!TOKEN.test(name) || /[\r\n\0]/.test(value)) throw new CurlTransportError(`invalid header ${JSON.stringify(raw_name)}`, 'curl');
		if (IDENTITY_HEADERS.has(name) && !opts.caller_identity_headers) continue;
		given.add(name);
		// `Name;` sends an empty value; `Name:` would remove the header.
		args.push('-H', value === '' ? `${name};` : `${name}: ${value}`);
	}
	for (const name of PROFILE_REQUEST_HEADERS) if (!given.has(name)) args.push('-H', `${name}:`);
	if (cookie) {
		if (/[\r\n\0]/.test(cookie)) throw new CurlTransportError('invalid cookie', 'curl');
		args.push('-H', `cookie: ${cookie}`);
	}
	args.push('--url', u.href);
	return args;
}

const CURL_EXIT: Record<number, string> = {
	6: 'could not resolve host', 7: 'could not connect', 28: 'timed out', 35: 'TLS handshake failed',
	56: 'connection reset while receiving', 63: 'body larger than max_bytes', 77: 'CA certificates missing or unreadable', 92: 'HTTP/2 stream error'
};

export function genius_curl_transport(opts: CurlTransportOptions = {}): CurlTransport {
	const binary = opts.binary || 'curl-impersonate';
	const target = opts.target || 'chrome154';
	const timeout_ms = opts.timeout_ms ?? 20_000;
	const max_redirects = opts.max_redirects ?? 5;
	const max_bytes = opts.max_bytes ?? 8 * 1024 * 1024;
	const caller_identity_headers = opts.caller_identity_headers ?? false;
	const proxy = opts.proxy || undefined;
	const spawn = opts.spawn ?? node_spawn;
	const jar = new TransportCookieJar();

	function missing(e: NodeJS.ErrnoException) {
		const why = e.code === 'ENOENT' ? 'not found' : e.code === 'EACCES' ? 'not executable' : `could not start (${e.code ?? e.message})`;
		return new CurlTransportError(`curl-impersonate binary ${why}: ${JSON.stringify(binary)}. Install lexiforest/curl-impersonate and pass its path as \`binary\`.`, 'missing_binary');
	}

	/** Runs the binary; resolves with stdout and stderr once it exits 0, rejects otherwise. */
	function run(args: string[], limit: number): Promise<{ stdout: Buffer; stderr: string }> {
		return new Promise((resolve, reject) => {
			let child: ChildProcess;
			try {
				child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
			} catch (e) {
				reject(missing(e as NodeJS.ErrnoException));
				return;
			}
			const out: Buffer[] = [];
			let out_bytes = 0;
			let err = '';
			let failure: Error | null = null;
			const fail = (e: Error) => {
				failure ??= e;
				child.kill('SIGKILL');
			};
			// curl's --max-time normally ends it first; this catches a hung process.
			const timer = setTimeout(() => fail(new CurlTransportError(`curl-impersonate timed out after ${timeout_ms} ms`, 'timeout')), timeout_ms + 2_000);
			child.stdout?.on('data', (chunk: Buffer) => {
				out_bytes += chunk.length;
				if (out_bytes > limit) fail(new CurlTransportError(`response body over ${limit} bytes`, 'too_large'));
				else out.push(chunk);
			});
			child.stderr?.on('data', (chunk: Buffer) => {
				if (err.length < MAX_STDERR) err += chunk.toString('utf8');
			});
			child.on('error', (e: NodeJS.ErrnoException) => {
				clearTimeout(timer);
				reject(failure ?? missing(e));
			});
			child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
				clearTimeout(timer);
				if (failure) return reject(failure);
				if (code !== 0) {
					const message = err.split(MARKER)[0].trim().split('\n').at(-1) || (signal ? `killed by ${signal}` : '');
					const kind = code === 28 ? 'timeout' : code === 63 ? 'too_large' : 'curl';
					return reject(new CurlTransportError(`curl-impersonate exited ${code}${code !== null && CURL_EXIT[code] ? ` (${CURL_EXIT[code]})` : ''}${message ? `: ${message}` : ''}`, kind));
				}
				resolve({ stdout: Buffer.concat(out), stderr: err });
			});
		});
	}

	async function once(url: string, headers: [string, string][]): Promise<RawResponse> {
		const args = curl_args(url, headers, jar.header(url), { target, timeout_ms, max_bytes, caller_identity_headers, proxy });
		const { stdout, stderr } = await run(args, max_bytes);
		const trailer = parse_curl_trailer(stderr);
		if (!trailer || trailer.status === 0) throw new CurlTransportError(`unreadable curl-impersonate output${trailer?.errors ? `: ${trailer.errors.split('\n').at(-1)}` : ''}`, 'bad_output');
		return { status: trailer.status, headers: trailer.headers, body: stdout };
	}

	const transport = (async (url: string, headers: [string, string][]) => {
		let current = url;
		for (let hop = 0; ; hop++) {
			const res = await once(current, headers);
			jar.merge(res.headers['set-cookie'] ?? [], current);
			const location = res.headers.location?.[0];
			if (REDIRECTS.has(res.status) && location && hop < max_redirects) {
				current = new URL(location, current).href;
				continue;
			}
			const out = new Headers();
			for (const [name, values] of Object.entries(res.headers)) {
				// The body is decoded already; its length and coding no longer apply.
				if (name === 'content-encoding' || name === 'content-length' || name === 'transfer-encoding') continue;
				for (const v of values) out.append(name, v);
			}
			const response = new Response(res.status === 204 || res.status === 304 ? null : new Uint8Array(res.body), { status: res.status, headers: out });
			Object.defineProperty(response, 'url', { value: current });
			return response;
		}
	}) as CurlTransport;
	transport.cookies = url => jar.header(url);
	transport.reset = () => jar.clear();
	transport.probe = async () => (await run(['-q', '--version'], 64 * 1024)).stdout.toString('utf8').split('\n')[0].trim();
	return transport;
}
