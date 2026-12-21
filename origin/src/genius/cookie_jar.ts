// No platform imports: shared by the Node transports (node_transport.ts, curl_transport.ts).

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
