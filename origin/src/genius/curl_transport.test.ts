import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { curl_args, CurlTransportError, genius_curl_transport, parse_curl_trailer } from '@origin/genius/curl_transport';
import type { CurlTransportOptions } from '@origin/genius/curl_transport';

// Offline: curl-impersonate is replaced by a fake process (no binary, no network).

const MARKER = '\n@@genius-curl@@';
const trailer = (status: number, headers: Record<string, string[]> = {}) => `${MARKER}${status}\n${JSON.stringify(headers)}`;

interface Reply { status?: number; headers?: Record<string, string[]>; body?: string; exit?: number; stderr?: string; error?: NodeJS.ErrnoException; hang?: boolean }

/** A spawn that answers each call with the next reply and records the argv. */
function fake_spawn(replies: Reply[]) {
	const calls: { command: string; args: string[] }[] = [];
	const kills: string[] = [];
	const spawn = ((command: string, args: readonly string[]) => {
		calls.push({ command, args: [...args] });
		const reply = replies.shift() ?? { status: 500 };
		const child = Object.assign(new EventEmitter(), {
			stdout: new PassThrough(),
			stderr: new PassThrough(),
			kill: (signal: string) => {
				kills.push(signal);
				setImmediate(() => child.emit('close', null, signal));
				return true;
			}
		});
		setImmediate(() => {
			if (reply.error) return child.emit('error', reply.error);
			if (reply.hang) return;
			if (reply.body) child.stdout.write(reply.body);
			child.stderr.write((reply.stderr ?? '') + (reply.exit ? '' : trailer(reply.status ?? 200, reply.headers)));
			child.stdout.end();
			child.stderr.end();
			setImmediate(() => child.emit('close', reply.exit ?? 0, null));
		});
		return child;
	}) as unknown as NonNullable<CurlTransportOptions['spawn']>;
	return { spawn, calls, kills };
}

const header_args = (args: string[]) => args.flatMap((a, i) => (args[i - 1] === '-H' ? [a] : []));

afterEach(() => {
	vi.useRealTimers();
});

describe('curl_args', () => {
	const opts = { target: 'chrome154', timeout_ms: 15_000, max_bytes: 1000, caller_identity_headers: false };

	test('impersonates, keeps the profile identity, removes profile request headers the caller did not give', () => {
		const args = curl_args('https://genius.com/api/search/multi?q=a+b', [
			['sec-ch-ua-platform', '"Windows"'], ['x-requested-with', 'XMLHttpRequest'], ['user-agent', 'UA'], ['accept', 'application/json'],
			['sec-fetch-site', 'same-origin'], ['referer', 'https://genius.com/search?q=a'], ['cookie', 'ignored=1'], ['priority', 'u=1, i']
		], 'a=1; b=2', opts);
		expect(args.slice(0, 5)).toEqual(['-q', '--silent', '--show-error', '--impersonate', 'chrome154']);
		expect(args).toContain('--compressed');
		expect(args[args.indexOf('--max-time') + 1]).toBe('15');
		expect(args[args.indexOf('--max-filesize') + 1]).toBe('1000');
		expect(args.slice(-2)).toEqual(['--url', 'https://genius.com/api/search/multi?q=a+b']);
		expect(header_args(args)).toEqual([
			'x-requested-with: XMLHttpRequest', 'accept: application/json', 'sec-fetch-site: same-origin', 'referer: https://genius.com/search?q=a', 'priority: u=1, i',
			'upgrade-insecure-requests:', 'sec-fetch-mode:', 'sec-fetch-user:', 'sec-fetch-dest:', 'cache-control:',
			'cookie: a=1; b=2'
		]);
	});

	test('the caller\'s identity headers when asked; an empty value is sent, not removed', () => {
		const args = curl_args('https://genius.com/', [['user-agent', 'UA'], ['x-empty', '']], '', { ...opts, caller_identity_headers: true });
		expect(header_args(args).slice(0, 2)).toEqual(['user-agent: UA', 'x-empty;']);
		expect(header_args(args).some(h => h.startsWith('cookie'))).toBe(false);
	});

	test('a proxy only when given', () => {
		expect(curl_args('https://genius.com/', [], '', opts)).not.toContain('--proxy');
		const args = curl_args('https://genius.com/', [], '', { ...opts, proxy: 'socks5h://u:p@100.64.0.1:1080' });
		expect(args[args.indexOf('--proxy') + 1]).toBe('socks5h://u:p@100.64.0.1:1080');
	});

	test('refuses header injection and non-http URLs', () => {
		expect(() => curl_args('https://genius.com/', [['referer', 'x\r\nhost: evil']], '', opts)).toThrow(CurlTransportError);
		expect(() => curl_args('https://genius.com/', [['bad name', 'x']], '', opts)).toThrow(CurlTransportError);
		expect(() => curl_args('file:///etc/passwd', [], '', opts)).toThrow(CurlTransportError);
	});
});

describe('parse_curl_trailer', () => {
	test('status and every header value, after error text', () => {
		const parsed = parse_curl_trailer(`curl: warning${trailer(403, { 'Set-Cookie': ['a=1', 'b=2'], 'cf-mitigated': ['challenge'] })}`);
		expect(parsed).toEqual({ status: 403, headers: { 'set-cookie': ['a=1', 'b=2'], 'cf-mitigated': ['challenge'] }, errors: 'curl: warning' });
	});

	test('null without the marker or with broken JSON', () => {
		expect(parse_curl_trailer('curl: (6) Could not resolve host')).toBeNull();
		expect(parse_curl_trailer(`${MARKER}200\n{"a":`)).toBeNull();
	});
});

describe('genius_curl_transport', () => {
	test('a response: status, headers, decoded body, Set-Cookie merged and sent next time', async () => {
		const { spawn, calls } = fake_spawn([
			{ status: 200, body: '{"ok":true}', headers: { 'content-type': ['application/json'], 'content-encoding': ['br'], 'set-cookie': ['__cf_bm=x; Path=/; Domain=genius.com; Max-Age=1800', 'host=1; Path=/'] } },
			{ status: 200, body: 'two' }
		]);
		const transport = genius_curl_transport({ binary: '/opt/ci/curl-impersonate', spawn });
		const res = await transport('https://genius.com/api/search/multi?q=a', [['accept', 'application/json']]);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
		expect(res.headers.get('content-type')).toBe('application/json');
		expect(res.headers.get('content-encoding')).toBeNull();
		expect(calls[0].command).toBe('/opt/ci/curl-impersonate');
		expect(header_args(calls[0].args).some(h => h.startsWith('cookie'))).toBe(false);
		await transport('https://genius.com/Song-lyrics', []);
		expect(header_args(calls[1].args)).toContain('cookie: __cf_bm=x; host=1');
		expect(transport.cookies('https://www.genius.com/')).toBe('__cf_bm=x');
	});

	test('follows redirects itself, merging each hop\'s cookies (and deletions)', async () => {
		const { spawn, calls } = fake_spawn([
			{ status: 200, headers: { 'set-cookie': ['old=1; Path=/'] } },
			{ status: 301, headers: { 'location': ['/new-path'], 'set-cookie': ['hop=1; Path=/', 'old=; Max-Age=0; Path=/'] } },
			{ status: 200, body: 'final' }
		]);
		const transport = genius_curl_transport({ spawn });
		await transport('https://genius.com/', []);
		const res = await transport('https://genius.com/old', []);
		expect(await res.text()).toBe('final');
		expect(res.url).toBe('https://genius.com/new-path');
		expect(calls[2].args.at(-1)).toBe('https://genius.com/new-path');
		expect(header_args(calls[2].args)).toContain('cookie: hop=1');
		expect(calls[0].command).toBe('curl-impersonate');
	});

	test('a challenge is returned as a response, with its cookies kept', async () => {
		const { spawn } = fake_spawn([{ status: 403, body: '<title>Just a moment...</title>', headers: { 'cf-mitigated': ['challenge'], 'set-cookie': ['__cf_bm=y; Path=/; Domain=genius.com'] } }]);
		const transport = genius_curl_transport({ spawn });
		const res = await transport('https://genius.com/', []);
		expect(res.status).toBe(403);
		expect(res.headers.get('cf-mitigated')).toBe('challenge');
		expect(transport.cookies('https://genius.com/')).toBe('__cf_bm=y');
	});

	test('a missing binary is a clear error', async () => {
		const enoent = Object.assign(new Error('spawn /nope ENOENT'), { code: 'ENOENT' });
		const { spawn } = fake_spawn([{ error: enoent }, { error: enoent }]);
		const transport = genius_curl_transport({ binary: '/nope', spawn });
		await expect(transport('https://genius.com/', [])).rejects.toMatchObject({ code: 'missing_binary', message: expect.stringContaining('binary not found: "/nope"') });
		await expect(transport.probe()).rejects.toMatchObject({ code: 'missing_binary' });
	});

	test('curl\'s own timeout and failures', async () => {
		const { spawn } = fake_spawn([
			{ exit: 28, stderr: 'curl: (28) Operation timed out after 15000 milliseconds' },
			{ exit: 43, stderr: 'curl: (43) Unknown impersonation target \'chrome999\'.' }
		]);
		const transport = genius_curl_transport({ spawn });
		await expect(transport('https://genius.com/', [])).rejects.toMatchObject({ code: 'timeout', message: expect.stringContaining('exited 28 (timed out): curl: (28)') });
		await expect(transport('https://genius.com/', [])).rejects.toMatchObject({ code: 'curl', message: expect.stringContaining('Unknown impersonation target') });
	});

	test('a hung process is killed after the timeout', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const { spawn, kills } = fake_spawn([{ hang: true }]);
		const transport = genius_curl_transport({ spawn, timeout_ms: 1_000 });
		const pending = expect(transport('https://genius.com/', [])).rejects.toMatchObject({ code: 'timeout' });
		await vi.advanceTimersByTimeAsync(3_100);
		await pending;
		expect(kills).toEqual(['SIGKILL']);
	});

	test('a body over max_bytes is refused', async () => {
		const { spawn, kills } = fake_spawn([{ status: 200, body: 'x'.repeat(100) }]);
		const transport = genius_curl_transport({ spawn, max_bytes: 10 });
		await expect(transport('https://genius.com/', [])).rejects.toMatchObject({ code: 'too_large' });
		expect(kills).toEqual(['SIGKILL']);
	});

	test('probe reads the version line', async () => {
		const { spawn, calls } = fake_spawn([{ status: 0, body: 'curl 8.23.0-IMPERSONATE (Linux)\nRelease-Date: x\n' }]);
		expect(await genius_curl_transport({ spawn }).probe()).toBe('curl 8.23.0-IMPERSONATE (Linux)');
		expect(calls[0].args).toEqual(['-q', '--version']);
	});
});
