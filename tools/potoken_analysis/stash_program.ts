import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { YouTubeSession } from '@origin/youtube/session';

// Fetches ONE BotGuard page challenge (the full-weight variant YouTube itself uses) and pins it.
// Uses the YouTubei.js page-challenge path which gives a 4× richer program than the bgutils-js
// API challenge — this is what surfaces the Node/browser environment differences under study.
// ytcfg is captured as part of the same fetch; no separate network pass needed.

const STORE_DIR = join(__dirname, 'programs');

export interface StashedProgram {
	interpreter_hash: string;
	global_name: string;
	program: string;
	interpreter: string;
	fetched_at: string;
	ytcfg?: Record<string, unknown>;
}

async function fetch_page_challenge(): Promise<StashedProgram | string> {
	YouTubeSession.preload_cookies();
	const botguard = await YouTubeSession.get_botguard({});
	const ch = await botguard.getChallenge({ atn_page_url: 'https://www.youtube.com', engagement_type: 'ENGAGEMENT_TYPE_UNKNOWN', ids: [] });
	const bgc = ch.bg_challenge;
	if (!bgc.program || !bgc.global_name) return 'page challenge missing program or global_name';

	const raw_url = bgc.interpreter_url?.private_do_not_access_or_else_trusted_resource_url_wrapped_value ?? bgc.interpreter_url?.private_do_not_access_or_else_safe_script_wrapped_value ?? '';
	const url = raw_url.startsWith('//') ? `https:${raw_url}` : raw_url;
	let interpreter = bgc.interpreter_javascript?.private_do_not_access_or_else_safe_script_wrapped_value;
	if (!interpreter) {
		if (!url) return 'challenge has neither inline interpreter JS nor an interpreter URL';
		interpreter = await fetch(url).then(r => r.text()).catch(() => undefined);
		if (!interpreter) return `failed to fetch interpreter from ${url}`;
	}

	return {
		interpreter_hash: bgc.interpreter_hash ?? 'unknown',
		global_name: bgc.global_name,
		program: bgc.program,
		interpreter,
		fetched_at: new Date().toISOString(),
		ytcfg: bgc.ytcfg as Record<string, unknown> | undefined
	};
}

async function main(): Promise<void> {
	console.log('fetching page challenge + ytcfg…');
	const stash = await fetch_page_challenge();
	if (typeof stash === 'string') { console.error(`error: ${stash}`); process.exit(1); }

	mkdirSync(STORE_DIR, { recursive: true });
	const safe_hash = stash.interpreter_hash.replace(/[^a-zA-Z0-9_-]/g, '_') || 'unknown';
	const file = join(STORE_DIR, `${safe_hash}.json`);
	writeFileSync(file, JSON.stringify(stash, null, 2));

	console.log(`stashed program:`);
	console.log(`  interpreter_hash : ${stash.interpreter_hash}`);
	console.log(`  global_name      : ${stash.global_name}`);
	console.log(`  program          : ${stash.program.length} chars`);
	console.log(`  interpreter      : ${stash.interpreter.length} chars`);
	console.log(`  ytcfg keys       : ${Object.keys(stash.ytcfg ?? {}).length}`);
	console.log(`  → ${file}`);
	console.log(`\ndiff it with:  npx ts-node -T tools/diff_responses.ts ${safe_hash}`);
}

if (require.main === module) void main();
