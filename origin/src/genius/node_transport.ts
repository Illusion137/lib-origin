// Node only (node:http2, node:zlib): never import this from code bundled for React Native.
import http2 from 'node:http2';
import zlib from 'node:zlib';
import type { Genius } from '@origin/genius/genius';

/**
 * A `Genius.GeniusFetch` for servers. genius.com's Cloudflare challenges Node's default clients (fetch/undici over
 * HTTP/1.1, and undici's HTTP/2 with Node's default TLS hello), while HTTP/2 from `node:http2` with Chrome's cipher
 * order, signature algorithms, groups, SETTINGS and connection window gets through without any browser cookie.
 * (Node can't reproduce Chrome's GREASE, extension set/order or certificate compression, so its JA4 still differs from
 * Chrome's; Cloudflare could start challenging it, and callers should treat a 403 `cf-mitigated: challenge` as such.)
 *
 * Requests go out as `:method, :authority, :scheme, :path` and then the given headers in order, with the jar's
 * `cookie` before `priority` where Chrome puts it. Every response (redirect hops and errors included) has its
 * Set-Cookie merged into the jar: new cookies are added, existing ones overwritten in place, expired ones dropped.
 * Redirects are followed by hand. Bodies are decoded (br, gzip, deflate, zstd).
 */
export interface NodeTransportOptions {
	timeout_ms?: number;
	max_redirects?: number;
	/** Close an HTTP/2 session after this long without requests. */
	idle_ms?: number;
}

export interface NodeTransport extends Genius.GeniusFetch {
	/** The cookies held now, in the order they're sent. */
	cookies(url: string): string;
	/** Drops every cookie and session. */
	reset(): void;
}

const CHROME_CIPHERS = [
	'TLS_AES_128_GCM_SHA256', 'TLS_AES_256_GCM_SHA384', 'TLS_CHACHA20_POLY1305_SHA256',
	'ECDHE-ECDSA-AES128-GCM-SHA256', 'ECDHE-RSA-AES128-GCM-SHA256', 'ECDHE-ECDSA-AES256-GCM-SHA384', 'ECDHE-RSA-AES256-GCM-SHA384',
	'ECDHE-ECDSA-CHACHA20-POLY1305', 'ECDHE-RSA-CHACHA20-POLY1305', 'ECDHE-RSA-AES128-SHA', 'ECDHE-RSA-AES256-SHA',
	'AES128-GCM-SHA256', 'AES256-GCM-SHA384', 'AES128-SHA', 'AES256-SHA'
].join(':');
const CHROME_SIGALGS = 'ecdsa_secp256r1_sha256:rsa_pss_rsae_sha256:rsa_pkcs1_sha256:ecdsa_secp384r1_sha384:rsa_pss_rsae_sha384:rsa_pkcs1_sha384:rsa_pss_rsae_sha512:rsa_pkcs1_sha512';
/** X25519MLKEM768 needs OpenSSL 3.5 (Node 24+); without it the hello offers the rest. */
const CHROME_GROUPS = ['X25519MLKEM768:X25519:P-256:P-384', 'X25519:P-256:P-384'];
const CHROME_SETTINGS: http2.Settings = { headerTableSize: 65536, enablePush: false, initialWindowSize: 6291456, maxHeaderListSize: 262144 };
/** Chrome's connection window: a WINDOW_UPDATE of 15663105 on top of the default 65535. */
const CHROME_CONNECTION_WINDOW = 15_728_640;

interface StoredCookie { name: string; value: string; domain: string; host_only: boolean; path: string; expires: number; created: number }

/** Browser cookie semantics, enough for one site: domain/path matching, Max-Age/Expires, overwrite in place. */
export class TransportCookieJar {
	private list: StoredCookie[] = [];
	private seq = 0;

	header(url: string): string {
		const u = new URL(url);
		const now = Date.now();
		this.list = this.list.filter(c => c.expires > now);
		return this.list
			.filter(c => (c.host_only ? u.hostname === c.domain : u.hostname === c.domain || u.hostname.endsWith(`.${c.domain}`))
				&& (u.pathname === c.path || u.pathname.startsWith(c.path.endsWith('/') ? c.path : `${c.path}/`)))
			.sort((a, b) => b.path.length - a.path.length || a.created - b.created)
			.map(c => `${c.name}=${c.value}`).join('; ');
	}

	/** Merges Set-Cookie lines from a response to `url`. */
	merge(set_cookies: readonly string[], url: string) {
		const u = new URL(url);
		for (const line of set_cookies) {
			const [pair, ...attrs] = line.split(';').map(part => part.trim());
			const eq = pair.indexOf('=');
			if (eq < 1) continue;
			const name = pair.slice(0, eq);
			const value = pair.slice(eq + 1);
			let domain = u.hostname;
			let host_only = true;
			let path = u.pathname.replace(/\/[^/]*$/, '') || '/';
			let expires = Infinity;
			let max_age: number | null = null;
			for (const attr of attrs) {
				const i = attr.indexOf('=');
				const key = (i < 0 ? attr : attr.slice(0, i)).toLowerCase();
				const v = i < 0 ? '' : attr.slice(i + 1);
				if (key === 'domain' && v) {
					domain = v.replace(/^\./, '').toLowerCase();
					host_only = false;
				} else if (key === 'path' && v.startsWith('/')) path = v;
				else if (key === 'expires') {
					const t = Date.parse(v);
					if (!Number.isNaN(t)) expires = t;
				} else if (key === 'max-age' && /^-?\d+$/.test(v)) max_age = Number(v);
			}
			if (max_age !== null) expires = max_age <= 0 ? 0 : Date.now() + max_age * 1000;
			// A cookie for another site is ignored.
			if (!(u.hostname === domain || u.hostname.endsWith(`.${domain}`))) continue;
			const i = this.list.findIndex(c => c.name === name && c.domain === domain && c.path === path);
			if (expires <= Date.now()) {
				if (i >= 0) this.list.splice(i, 1);
			} else if (i >= 0) Object.assign(this.list[i], { value, host_only, expires });
			else this.list.push({ name, value, domain, host_only, path, expires, created: this.seq++ });
		}
	}

	clear() {
		this.list = [];
	}
}

function decode(body: Buffer, encoding: string | undefined): Buffer {
	switch (encoding?.trim().toLowerCase()) {
		case 'br': return zlib.brotliDecompressSync(body);
		case 'gzip': return zlib.gunzipSync(body);
		case 'deflate': return zlib.inflateSync(body);
		case 'zstd': {
			const zstd = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync;
			if (!zstd) throw new Error('zstd response, but this Node has no zstd');
			return zstd(body);
		}
		default: return body;
	}
}

/** Without zstd support in this Node, don't offer it. */
const ACCEPTS_ZSTD = typeof (zlib as unknown as { zstdDecompressSync?: unknown }).zstdDecompressSync === 'function';

interface RawResponse { status: number; headers: http2.IncomingHttpHeaders; body: Buffer }

export function genius_node_transport(opts: NodeTransportOptions = {}): NodeTransport {
	const timeout_ms = opts.timeout_ms ?? 15_000;
	const max_redirects = opts.max_redirects ?? 5;
	const idle_ms = opts.idle_ms ?? 60_000;
	const jar = new TransportCookieJar();
	const sessions = new Map<string, { session: http2.ClientHttp2Session; idle?: NodeJS.Timeout }>();
	let groups = CHROME_GROUPS[0];

	function session_for(origin: string): http2.ClientHttp2Session {
		const held = sessions.get(origin);
		if (held && !held.session.closed && !held.session.destroyed) {
			clearTimeout(held.idle);
			return held.session;
		}
		const url = new URL(origin);
		const session = http2.connect(origin, {
			servername: url.hostname,
			ALPNProtocols: ['h2'],
			ciphers: CHROME_CIPHERS,
			sigalgs: CHROME_SIGALGS,
			ecdhCurve: groups,
			minVersion: 'TLSv1.2',
			maxVersion: 'TLSv1.3',
			settings: CHROME_SETTINGS
		});
		session.on('connect', () => session.setLocalWindowSize(CHROME_CONNECTION_WINDOW));
		session.on('error', () => sessions.delete(origin));
		session.on('close', () => sessions.delete(origin));
		session.on('goaway', () => sessions.delete(origin));
		sessions.set(origin, { session });
		return session;
	}

	function release(origin: string) {
		const held = sessions.get(origin);
		if (!held) return;
		clearTimeout(held.idle);
		held.idle = setTimeout(() => { held.session.close(); sessions.delete(origin); }, idle_ms);
		held.idle.unref();
	}

	function once(url: string, headers: [string, string][]): Promise<RawResponse> {
		const u = new URL(url);
		return new Promise<RawResponse>((resolve, reject) => {
			let session: http2.ClientHttp2Session;
			try {
				session = session_for(u.origin);
			} catch (e) {
				// An OpenSSL without X25519MLKEM768 refuses the groups list: retry without it.
				if (groups === CHROME_GROUPS[0] && /curve|group/i.test(String(e))) {
					groups = CHROME_GROUPS[1];
					session = session_for(u.origin);
				} else return reject(e instanceof Error ? e : new Error(String(e)));
			}
			const out: http2.OutgoingHttpHeaders = { ':method': 'GET', ':authority': u.host, ':scheme': 'https', ':path': u.pathname + u.search };
			const cookie = jar.header(url);
			let cookie_sent = false;
			for (const [name, value] of headers) {
				const key = name.toLowerCase();
				if (key === 'cookie' || key.startsWith(':')) continue;
				if (key === 'priority' && cookie && !cookie_sent) {
					out.cookie = cookie;
					cookie_sent = true;
				}
				out[key] = key === 'accept-encoding' && !ACCEPTS_ZSTD ? value.replace(/,\s*zstd/i, '') : value;
			}
			if (cookie && !cookie_sent) out.cookie = cookie;
			const req = session.request(out);
			const chunks: Buffer[] = [];
			let response: http2.IncomingHttpHeaders = {};
			const timer = setTimeout(() => req.close(http2.constants.NGHTTP2_CANCEL), timeout_ms);
			req.on('response', (h) => { response = h; });
			req.on('data', (chunk: Buffer) => chunks.push(chunk));
			req.on('end', () => {
				clearTimeout(timer);
				release(u.origin);
				resolve({ status: Number(response[':status']), headers: response, body: Buffer.concat(chunks) });
			});
			req.on('error', (e) => {
				clearTimeout(timer);
				reject(e);
			});
			req.on('close', () => {
				clearTimeout(timer);
				if (response[':status'] === undefined) reject(new Error(`genius request closed without a response (${url})`));
			});
			req.end();
		});
	}

	const transport = (async (url: string, headers: [string, string][]) => {
		let current = url;
		for (let hop = 0; ; hop++) {
			const res = await once(current, headers);
			const set_cookie = res.headers['set-cookie'];
			jar.merge(set_cookie === undefined ? [] : Array.isArray(set_cookie) ? set_cookie : [set_cookie], current);
			const location = res.headers.location;
			if (res.status >= 300 && res.status < 400 && typeof location === 'string' && hop < max_redirects) {
				current = new URL(location, current).href;
				continue;
			}
			const out = new Headers();
			for (const [name, value] of Object.entries(res.headers)) {
				if (name.startsWith(':') || value === undefined || name === 'content-encoding' || name === 'content-length') continue;
				for (const v of Array.isArray(value) ? value : [value]) out.append(name, v);
			}
			const body = decode(res.body, res.headers['content-encoding']);
			const response = new Response(res.status === 204 || res.status === 304 ? null : new Uint8Array(body), { status: res.status, headers: out });
			Object.defineProperty(response, 'url', { value: current });
			return response;
		}
	}) as NodeTransport;
	transport.cookies = url => jar.header(url);
	transport.reset = () => {
		jar.clear();
		for (const { session, idle } of sessions.values()) {
			clearTimeout(idle);
			session.close();
		}
		sessions.clear();
	};
	return transport;
}
