import type { AnimatedArtwork, AnimatedArtworkFile, TrackAnimatedArtwork } from '@origin/illusi/types';
import { Illusi } from '@origin/illusi/illusi';
import { catch_log } from '@common/utils/error_util';
import { fs, load_native_fs } from '@native/fs/fs';
import { IllusiViews } from './illusi_views';
import { split_uri } from './illusive_utils';
import { Prefs } from './prefs';
import { SQLfs } from './sql/sql_fs';
import type { Track } from './types';
import { Wifi } from './wifi_utils';

export interface ResolvedAnimatedArtworkFile {
	file_id: string;
	// Local file URI when cached on disk, otherwise the remote public URL.
	uri: string;
	remote_url: string;
	is_local: boolean;
	width: number | null;
	height: number | null;
}

export interface ResolvedAnimatedArtwork {
	/** The album whose cover this is; for a track's own artwork, the track's album when known */
	album_id: string | null;
	/** Set when this is the track's own (uploaded) artwork rather than its album's cover */
	track_id: string | null;
	/** Length of a track's own artwork (null for album covers); see is_synced_animated_artwork */
	duration_ms: number | null;
	square: ResolvedAnimatedArtworkFile | null;
	tall: ResolvedAnimatedArtworkFile | null;
	bg_color: string | null;
}

interface MetadataCacheEntry {
	artwork: AnimatedArtwork | null;
	cached_at: number;
}

interface TrackCacheEntry {
	own: TrackAnimatedArtwork | null;
	album_id: string | null;
	cached_at: number;
}

interface PersistedIndex {
	albums: Record<string, MetadataCacheEntry>;
	tracks: Record<string, TrackCacheEntry>;
}

const INDEX_FILE = 'index.json';
const PLAYER_HTML_FILE = 'player.html';
const FOUND_TTL_MS = 7 * 86_400_000;
const NONE_TTL_MS = 12 * 3_600_000;
const MAX_METADATA_ENTRIES = 200;
const MAX_CACHED_VIDEOS = 40;
/** A track's own artwork at least this much taller than wide fills the full-screen (3:4) slot; anything else the square one */
const TALL_RATIO = 1.2;
const SYNC_TOLERANCE_MS = 2_000;
const SYNC_TOLERANCE_RATIO = 0.02;
const SAFE_VIDEO_NAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.mp4$/u;

const metadata_cache = new Map<string, MetadataCacheEntry>();
// By illusi_id: the track's own artwork, and its album (so a track without an album uri still finds the album's cover)
const track_cache = new Map<string, TrackCacheEntry>();
const track_album_cache = new Map<string, string | null>();
// By album id, or track_key(illusi_id) for a track's own artwork
const resolved_by_key = new Map<string, ResolvedAnimatedArtwork | null>();
const in_flight_meta = new Map<string, Promise<ResolvedAnimatedArtwork | null>>();
const in_flight_video = new Map<string, Promise<string | null>>();
const local_files = new Map<string, string>();
const listeners = new Map<string, Set<(art: ResolvedAnimatedArtwork | null) => void>>();

let index_loaded = false;
let index_loading: Promise<void> | null = null;
let dir_ready = false;

function remember<K, V>(map: Map<K, V>, key: K, value: V, max = MAX_METADATA_ENTRIES) {
	if (map.has(key)) map.delete(key);
	else if (map.size >= max) {
		const oldest = map.keys().next().value;
		if (oldest !== undefined) map.delete(oldest);
	}
	map.set(key, value);
}

function cache_dir(): string {
	return SQLfs.animated_artwork_directory('');
}

function has_storage_dir(): boolean {
	return cache_dir().length > 0 && cache_dir() !== 'animated_artwork_archive/';
}

async function ensure_dir(): Promise<boolean> {
	if (!has_storage_dir()) return false;
	if (dir_ready) return true;
	await load_native_fs();
	const dir = cache_dir();
	const info = await fs().get_info(dir);
	if (!info.exists) await fs().make_directory(dir);
	dir_ready = true;
	return true;
}

function is_fresh(entry: MetadataCacheEntry | TrackCacheEntry, now = Date.now()): boolean {
	const ttl = ('own' in entry ? entry.own : entry.artwork) ? FOUND_TTL_MS : NONE_TTL_MS;
	return now - entry.cached_at < ttl;
}

function track_key(illusi_id: string): string {
	return `track:${illusi_id}`;
}

function key_of(art: ResolvedAnimatedArtwork): string | null {
	return art.track_id ? track_key(art.track_id) : art.album_id;
}

/**
 * Whether a track's own animated artwork is about as long as the track (within 2 s or 2%), so it plays in step with
 * the track like a music video (seeking and pausing with it) instead of looping. Album covers never are.
 */
export function is_synced_animated_artwork(art: Pick<ResolvedAnimatedArtwork, 'track_id' | 'duration_ms'> | null | undefined, track_duration_s: number | undefined): boolean {
	if (!art?.track_id || art.duration_ms === null || !track_duration_s || track_duration_s <= 0) return false;
	const track_ms = track_duration_s * 1000;
	return Math.abs(art.duration_ms - track_ms) <= Math.max(SYNC_TOLERANCE_MS, track_ms * SYNC_TOLERANCE_RATIO);
}

function notify_key(key: string, art: ResolvedAnimatedArtwork | null) {
	const set = listeners.get(key);
	if (!set) return;
	const out = Prefs.get_pref('animated_artwork') ? art : null;
	for (const listener of set) {
		try {
			listener(out);
		} catch { /* ignore subscriber errors */ }
	}
}

Prefs.subscribe_pref_changes((key) => {
	if (key !== 'animated_artwork') return;
	for (const [k, art] of resolved_by_key) {
		notify_key(k, art);
	}
});

export function album_id_of_track(track: Pick<Track, 'uid' | 'album'> & { illusi_id?: string }): string | null {
	const uri = track.album?.uri;
	if (uri) {
		const [service, id] = split_uri(uri);
		if (service === 'illusi' && id) {
			const album_id = IllusiViews.album_id_of(id);
			if (album_id) return album_id;
		}
	}
	return track_album_cache.get(track.uid) ?? (track.illusi_id ? track_cache.get(track.illusi_id)?.album_id : null) ?? null;
}

function to_resolved_file(file: AnimatedArtworkFile | null): ResolvedAnimatedArtworkFile | null {
	if (!file) return null;
	const remote_url = Illusi.Albums.animated_artwork_url(file.file_id);
	const cached = local_files.get(file.file_id);
	return {
		file_id: file.file_id,
		uri: cached ?? remote_url,
		remote_url,
		is_local: cached !== undefined,
		width: file.width,
		height: file.height
	};
}

function build_resolved(album_id: string, raw: AnimatedArtwork | null): ResolvedAnimatedArtwork | null {
	if (!raw || (!raw.square && !raw.tall)) return null;
	return {
		album_id,
		track_id: null,
		duration_ms: null,
		square: to_resolved_file(raw.square),
		tall: to_resolved_file(raw.tall),
		bg_color: raw.bg_color
	};
}

function build_resolved_own(illusi_id: string, entry: TrackCacheEntry): ResolvedAnimatedArtwork | null {
	const own = entry.own;
	if (!own) return null;
	const file = to_resolved_file(own);
	const tall = own.width !== null && own.height !== null && own.height >= own.width * TALL_RATIO;
	return { album_id: entry.album_id, track_id: illusi_id, duration_ms: own.duration_ms, square: tall ? null : file, tall: tall ? file : null, bg_color: null };
}

/** Builds what's cached under `key` again (local files may have landed since) and remembers it. */
function rebuild(key: string): ResolvedAnimatedArtwork | null {
	let resolved: ResolvedAnimatedArtwork | null = null;
	if (key.startsWith('track:')) {
		const illusi_id = key.slice('track:'.length);
		const entry = track_cache.get(illusi_id);
		resolved = entry ? build_resolved_own(illusi_id, entry) : null;
	} else {
		resolved = build_resolved(key, metadata_cache.get(key)?.artwork ?? null);
	}
	resolved_by_key.set(key, resolved);
	return resolved;
}

async function persist_index(): Promise<void> {
	if (!await ensure_dir()) return;
	const serialized: PersistedIndex = { albums: {}, tracks: {} };
	const now = Date.now();
	for (const [album_id, entry] of metadata_cache) {
		if (is_fresh(entry, now)) serialized.albums[album_id] = entry;
	}
	for (const [illusi_id, entry] of track_cache) {
		if (is_fresh(entry, now)) serialized.tracks[illusi_id] = entry;
	}
	await fs().write_file_as_string(SQLfs.animated_artwork_directory(INDEX_FILE), JSON.stringify(serialized), { encoding: 'utf8' });
}

async function load_index(): Promise<void> {
	if (index_loaded) return;
	if (index_loading) {
		await index_loading;
		return;
	}
	index_loading = (async () => {
		try {
			if (!await ensure_dir()) return;
			const dir = cache_dir();
			const entries = await fs().read_directory(dir);
			if (Array.isArray(entries)) {
				for (const name of entries) {
					if (SAFE_VIDEO_NAME_RE.test(name)) {
						local_files.set(name, SQLfs.animated_artwork_directory(name));
					}
				}
			}
			const index_path = SQLfs.animated_artwork_directory(INDEX_FILE);
			const info = await fs().get_info(index_path);
			if (info.exists) {
				const raw = await fs().read_as_string(index_path, { encoding: 'utf8' });
				if (typeof raw === 'string') {
					const parsed = JSON.parse(raw) as Record<string, unknown>;
					// Older indexes were the album map alone
					const current = typeof parsed.albums === 'object' && parsed.albums !== null && !('cached_at' in parsed.albums);
					const index: PersistedIndex = current
						? { albums: parsed.albums as PersistedIndex['albums'], tracks: (parsed.tracks ?? {}) as PersistedIndex['tracks'] }
						: { albums: parsed as PersistedIndex['albums'], tracks: {} };
					const now = Date.now();
					for (const [album_id, entry] of Object.entries(index.albums)) {
						if (entry && typeof entry.cached_at === 'number' && is_fresh(entry, now)) {
							remember(metadata_cache, album_id, entry);
							rebuild(album_id);
						}
					}
					for (const [illusi_id, entry] of Object.entries(index.tracks)) {
						if (entry && typeof entry.cached_at === 'number' && is_fresh(entry, now)) {
							remember(track_cache, illusi_id, entry);
							rebuild(track_key(illusi_id));
						}
					}
				}
			}
		} catch (err) {
			catch_log(err);
		} finally {
			index_loaded = true;
			index_loading = null;
		}
	})();
	await index_loading;
}

async function can_fetch_over_network(): Promise<boolean> {
	if (!Prefs.get_pref('animated_artwork')) return false;
	if (Prefs.get_pref('animated_artwork_wifi_only') && !await Wifi.wifi_connected()) return false;
	return true;
}

async function prune_videos(): Promise<void> {
	if (!await ensure_dir()) return;
	const entries = await fs().read_directory(cache_dir());
	if (!Array.isArray(entries)) return;
	const videos: { path: string; name: string; modified_ms: number }[] = [];
	for (const name of entries) {
		if (!SAFE_VIDEO_NAME_RE.test(name)) continue;
		const full = SQLfs.animated_artwork_directory(name);
		const info = await fs().get_info(full);
		if (info.exists && !info.is_directory) {
			videos.push({ path: full, name, modified_ms: info.file_modified_ms });
		}
	}
	if (videos.length <= MAX_CACHED_VIDEOS) return;
	videos.sort((a, b) => b.modified_ms - a.modified_ms);
	for (const stale of videos.slice(MAX_CACHED_VIDEOS)) {
		await fs().remove(stale.path).catch(catch_log);
		local_files.delete(stale.name);
	}
}

async function cache_video_file(file_id: string): Promise<string | null> {
	if (!SAFE_VIDEO_NAME_RE.test(file_id)) return null;
	if (!await ensure_dir()) return null;
	const known = local_files.get(file_id);
	if (known) {
		const info = await fs().get_info(known);
		if (info.exists && info.size > 0) return known;
		local_files.delete(file_id);
	}
	const dest = SQLfs.animated_artwork_directory(file_id);
	const existing = await fs().get_info(dest);
	if (existing.exists && existing.size > 0) {
		local_files.set(file_id, dest);
		return dest;
	}
	const running = in_flight_video.get(file_id);
	if (running) return running;

	const task = (async (): Promise<string | null> => {
		if (!await can_fetch_over_network()) return null;
		const part = `${dest}.part`;
		try {
			await fs().remove(part).catch(() => undefined);
			const url = Illusi.Albums.animated_artwork_url(file_id);
			const downloaded = await fs().download_to_file(url, part);
			if (typeof downloaded !== 'string') return null;
			const info = await fs().get_info(part);
			if (!info.exists || info.size === 0) {
				await fs().remove(part).catch(() => undefined);
				return null;
			}
			await fs().remove(dest).catch(() => undefined);
			await fs().move(part, dest, {});
			local_files.set(file_id, dest);
			prune_videos().catch(catch_log);
			return dest;
		} catch (err) {
			await fs().remove(part).catch(() => undefined);
			catch_log(err);
			return null;
		}
	})();
	in_flight_video.set(file_id, task);
	try {
		return await task;
	} finally {
		in_flight_video.delete(file_id);
	}
}

async function prefetch_files(key: string, art: ResolvedAnimatedArtwork): Promise<void> {
	const files = [art.tall, art.square].filter((f): f is ResolvedAnimatedArtworkFile => f !== null);
	let changed = false;
	for (const f of files) {
		if (f.is_local) continue;
		const local = await cache_video_file(f.file_id);
		if (local && f.uri !== local) changed = true;
	}
	if (changed) notify_key(key, rebuild(key));
}

/** What's cached under `key`, with its videos fetched in the background unless `prefetch` is false. */
function settle(key: string, prefetch: boolean): ResolvedAnimatedArtwork | null {
	const resolved = rebuild(key);
	if (resolved && prefetch) prefetch_files(key, resolved).catch(catch_log);
	return resolved;
}

export function peek_track_animated_artwork(track: Pick<Track, 'uid' | 'album'> & { illusi_id?: string }): ResolvedAnimatedArtwork | null | undefined {
	if (!Prefs.get_pref('animated_artwork')) return null;
	const own = track.illusi_id ? track_cache.get(track.illusi_id) : undefined;
	if (track.illusi_id && own?.own && is_fresh(own)) {
		const key = track_key(track.illusi_id);
		return resolved_by_key.get(key) ?? rebuild(key);
	}
	const album_id = album_id_of_track(track);
	if (!album_id) return undefined;
	const entry = metadata_cache.get(album_id);
	if (!entry || !is_fresh(entry)) return undefined;
	return resolved_by_key.get(album_id) ?? rebuild(album_id);
}

/**
 * The track's own animated artwork when it has one, else its album's cover. With an illusi_id the track view answers
 * both (one request per track and TTL); without, or when that fails, the album's.
 */
export async function resolve_track_animated_artwork(
	track: Pick<Track, 'uid' | 'illusi_id' | 'album'>,
	opts: { prefetch_videos?: boolean } = {}
): Promise<ResolvedAnimatedArtwork | null> {
	if (!Prefs.get_pref('animated_artwork')) return null;
	await load_index();
	const prefetch = opts.prefetch_videos !== false;
	const illusi_id = track.illusi_id ?? null;

	const initial_album = album_id_of_track(track);
	if (!initial_album && !illusi_id) return null;

	const own_entry = illusi_id ? track_cache.get(illusi_id) : undefined;
	const album_fresh = (album_id: string | null) => {
		const entry = album_id ? metadata_cache.get(album_id) : undefined;
		return entry !== undefined && is_fresh(entry);
	};
	if (illusi_id && own_entry && is_fresh(own_entry)) {
		if (own_entry.own) return settle(track_key(illusi_id), prefetch);
		const album_id = initial_album ?? own_entry.album_id;
		if (!album_id) return null;
		if (album_fresh(album_id)) return settle(album_id, prefetch);
	} else if (!illusi_id && initial_album && album_fresh(initial_album)) {
		return settle(initial_album, prefetch);
	}

	const dedupe_key = illusi_id ? track_key(illusi_id) : initial_album!;
	const running = in_flight_meta.get(dedupe_key);
	if (running) return running;

	const task = (async (): Promise<ResolvedAnimatedArtwork | null> => {
		if (Illusi.get_session() === null || !await can_fetch_over_network()) return null;
		const now = Date.now();
		if (illusi_id) {
			const res = await Illusi.Tracks.get(illusi_id);
			if (!('error' in res)) {
				const album_id = res.album?.id ?? null;
				track_album_cache.set(track.uid, album_id);
				remember(track_cache, illusi_id, { own: res.animated_artwork ?? null, album_id, cached_at: now });
				if (album_id) remember(metadata_cache, album_id, { artwork: res.album?.animated_artwork ?? null, cached_at: now });
				persist_index().catch(catch_log);
				const own = rebuild(track_key(illusi_id));
				const album = album_id ? rebuild(album_id) : null;
				notify_key(track_key(illusi_id), own);
				// This track's subscribers still listen under the album's key; they'd flash its cover before their own
				if (album_id && !own) notify_key(album_id, album);
				const chosen = own ?? album;
				if (chosen && prefetch) prefetch_files(key_of(chosen)!, chosen).catch(catch_log);
				return chosen;
			}
		}
		const album_id = initial_album;
		if (!album_id) return null;
		const res = await Illusi.Albums.get(album_id);
		if ('error' in res) return null;
		remember(metadata_cache, album_id, { artwork: res.album.animated_artwork, cached_at: now });
		persist_index().catch(catch_log);
		const resolved = rebuild(album_id);
		notify_key(album_id, resolved);
		if (resolved && prefetch) prefetch_files(album_id, resolved).catch(catch_log);
		return resolved;
	})();

	in_flight_meta.set(dedupe_key, task);
	try {
		return await task;
	} finally {
		in_flight_meta.delete(dedupe_key);
	}
}

export function subscribe_track_animated_artwork(
	track: Pick<Track, 'uid' | 'illusi_id' | 'album'>,
	listener: (art: ResolvedAnimatedArtwork | null) => void
): () => void {
	// Listens under the album's key until the track turns out to have its own artwork
	let active_key = album_id_of_track(track);
	let unsub_key: (() => void) | undefined;

	const attach = (key: string) => {
		if (active_key === key && unsub_key) return;
		unsub_key?.();
		active_key = key;
		let set = listeners.get(key);
		if (!set) {
			set = new Set();
			listeners.set(key, set);
		}
		set.add(listener);
		unsub_key = () => {
			set.delete(listener);
			if (set.size === 0) listeners.delete(key);
		};
	};
	const key_for = (art: ResolvedAnimatedArtwork | null) => (art ? key_of(art) : null) ?? album_id_of_track(track);

	if (active_key) attach(active_key);

	let cancelled = false;
	const cached = peek_track_animated_artwork(track);
	if (cached !== undefined) {
		listener(cached);
	}
	resolve_track_animated_artwork(track, { prefetch_videos: true })
		.then((art) => {
			if (cancelled) return;
			const key = key_for(art);
			if (key) attach(key);
			listener(art);
		})
		.catch(catch_log);

	const unsub_pref = Prefs.subscribe_pref_changes((key) => {
		if (key !== 'animated_artwork') return;
		if (!Prefs.get_pref('animated_artwork')) {
			listener(null);
		} else {
			resolve_track_animated_artwork(track, { prefetch_videos: true })
				.then((art) => {
					if (cancelled) return;
					const key = key_for(art);
					if (key) attach(key);
					listener(art);
				})
				.catch(catch_log);
		}
	});

	return () => {
		cancelled = true;
		unsub_key?.();
		unsub_pref();
	};
}
