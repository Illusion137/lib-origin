import { CookieJar } from '@common/utils/cookie_util';
import { Prefs } from '@illusive/prefs';
import * as fs from 'fs';

const ENV_COOKIE_PREFS = {
	YOUTUBE_COOKIE_JAR: 'youtube_cookie_jar',
	YOUTUBE_MUSIC_COOKIE_JAR: 'youtube_music_cookie_jar',
	SPOTIFY_COOKIE_JAR: 'spotify_cookie_jar',
	SOUNDCLOUD_COOKIE_JAR: 'soundcloud_cookie_jar',
	AMAZON_MUSIC_COOKIE_JAR: 'amazon_music_cookie_jar',
	APPLE_MUSIC_COOKIE_JAR: 'apple_music_cookie_jar',
	BANDLAB_COOKIE_JAR: 'bandlab_cookie_jar'
} as const;

export default function load_cookies_env() {
	const env = fs.readFileSync('.env').toString();
	for (const line of env.split('\n')) {
		const split_index = line.indexOf('=');
		if (split_index === -1) continue;
		const key = line.slice(0, split_index).trim();
		if (!(key in ENV_COOKIE_PREFS)) continue;
		const value = line.slice(split_index + 1).trim().replace(/^['"]|['"]$/g, '').replace(/\\/g, '');
		Prefs.prefs[ENV_COOKIE_PREFS[key as keyof typeof ENV_COOKIE_PREFS]].current_value = CookieJar.fromString(value);
	}
}
