import type { AnimatedArtwork, AnimatedArtworkFile } from '@origin/illusi/types';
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
	album_id: string;
	square: ResolvedAnimatedArtworkFile | null;
	tall: ResolvedAnimatedArtworkFile | null;
	bg_color: string | null;
}

interface MetadataCacheEntry {
	artwork: AnimatedArtwork | null;
	cached_at: number;
}

const INDEX_FILE = 'index.json';
const PLAYER_HTML_FILE = 'player.html';
const FOUND_TTL_MS = 7 * 86_400_000;
const NONE_TTL_MS = 12 * 3_600_000;
const MAX_METADATA_ENTRIES = 200;
const MAX_CACHED_VIDEOS = 40;
const SAFE_VIDEO_NAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.mp4$/u;

const metadata_cache = new Map<string, MetadataCacheEntry>();
const track_album_cache = new Map<string, string | null>();
const resolved_by_album = new Map<string, ResolvedAnimatedArtwork | null>();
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

function is_fresh(entry: MetadataCacheEntry, now = Date.now()): boolean {
	const ttl = entry.artwork ? FOUND_TTL_MS : NONE_TTL_MS;
	return now - entry.cached_at < ttl;
}

function notify_album(album_id: string, art: ResolvedAnimatedArtwork | null) {
	const set = listeners.get(album_id);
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
	for (const [album_id, art] of resolved_by_album) {
		notify_album(album_id, art);
	}
});

export function album_id_of_track(track: Pick<Track, 'uid' | 'album'>): string | null {
	const uri = track.album?.uri;
	if (uri) {
		const [service, id] = split_uri(uri);
		if (service === 'illusi' && id) {
			const album_id = IllusiViews.album_id_of(id);
			if (album_id) return album_id;
		}
	}
	return track_album_cache.get(track.uid) ?? null;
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
		square: to_resolved_file(raw.square),
		tall: to_resolved_file(raw.tall),
		bg_color: raw.bg_color
	};
}

async function persist_index(): Promise<void> {
	if (!await ensure_dir()) return;
	const serialized: Record<string, MetadataCacheEntry> = {};
	const now = Date.now();
	for (const [album_id, entry] of metadata_cache) {
		if (is_fresh(entry, now)) serialized[album_id] = entry;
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
					const parsed = JSON.parse(raw) as Record<string, MetadataCacheEntry>;
					const now = Date.now();
					for (const [album_id, entry] of Object.entries(parsed)) {
						if (entry && typeof entry.cached_at === 'number' && is_fresh(entry, now)) {
							remember(metadata_cache, album_id, entry);
							resolved_by_album.set(album_id, build_resolved(album_id, entry.artwork));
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

async function prefetch_files(album_id: string, art: ResolvedAnimatedArtwork): Promise<void> {
	const files = [art.tall, art.square].filter((f): f is ResolvedAnimatedArtworkFile => f !== null);
	let changed = false;
	for (const f of files) {
		if (f.is_local) continue;
		const local = await cache_video_file(f.file_id);
		if (local && f.uri !== local) changed = true;
	}
	if (changed) {
		const raw = metadata_cache.get(album_id)?.artwork ?? null;
		const updated = build_resolved(album_id, raw);
		resolved_by_album.set(album_id, updated);
		notify_album(album_id, updated);
	}
}

export function peek_track_animated_artwork(track: Pick<Track, 'uid' | 'album'>): ResolvedAnimatedArtwork | null | undefined {
	if (!Prefs.get_pref('animated_artwork')) return null;
	const album_id = album_id_of_track(track);
	if (!album_id) return undefined;
	const entry = metadata_cache.get(album_id);
	if (!entry || !is_fresh(entry)) return undefined;
	const resolved = resolved_by_album.get(album_id) ?? build_resolved(album_id, entry.artwork);
	resolved_by_album.set(album_id, resolved);
	return resolved;
}

export async function resolve_track_animated_artwork(
	track: Pick<Track, 'uid' | 'illusi_id' | 'album'>,
	opts: { prefetch_videos?: boolean } = {}
): Promise<ResolvedAnimatedArtwork | null> {
	if (!Prefs.get_pref('animated_artwork')) return null;
	await load_index();

	const initial_album = album_id_of_track(track);
	const dedupe_key = initial_album ?? track.illusi_id ?? track.uid;
	if (!initial_album && !track.illusi_id) return null;

	const existing_entry = initial_album ? metadata_cache.get(initial_album) : undefined;
	if (initial_album && existing_entry && is_fresh(existing_entry)) {
		const current = build_resolved(initial_album, existing_entry.artwork);
		resolved_by_album.set(initial_album, current);
		if (current && opts.prefetch_videos !== false) {
			prefetch_files(initial_album, current).catch(catch_log);
		}
		return current;
	}

	const running = in_flight_meta.get(dedupe_key);
	if (running) return running;

	const task = (async (): Promise<ResolvedAnimatedArtwork | null> => {
		if (Illusi.get_session() === null || !await can_fetch_over_network()) return null;
		let album_id = initial_album;
		let artwork: AnimatedArtwork | null = null;
		let resolved_ok = false;

		if (album_id) {
			const res = await Illusi.Albums.get(album_id);
			if (!('error' in res)) {
				artwork = res.album.animated_artwork;
				resolved_ok = true;
			}
		} else if (track.illusi_id) {
			const res = await Illusi.Tracks.get(track.illusi_id);
			if (!('error' in res)) {
				album_id = res.album?.id ?? null;
				track_album_cache.set(track.uid, album_id);
				artwork = res.album?.animated_artwork ?? null;
				resolved_ok = true;
			}
		}
		if (!resolved_ok || !album_id) return null;

		remember(metadata_cache, album_id, { artwork, cached_at: Date.now() });
		const resolved = build_resolved(album_id, artwork);
		resolved_by_album.set(album_id, resolved);
		persist_index().catch(catch_log);
		notify_album(album_id, resolved);
		if (resolved && opts.prefetch_videos !== false) {
			prefetch_files(album_id, resolved).catch(catch_log);
		}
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
	let active_album_id = album_id_of_track(track);
	let unsub_album: (() => void) | undefined;

	const attach = (album_id: string) => {
		if (active_album_id === album_id && unsub_album) return;
		unsub_album?.();
		active_album_id = album_id;
		let set = listeners.get(album_id);
		if (!set) {
			set = new Set();
			listeners.set(album_id, set);
		}
		set.add(listener);
		unsub_album = () => {
			set.delete(listener);
			if (set.size === 0) listeners.delete(album_id);
		};
	};

	if (active_album_id) attach(active_album_id);

	let cancelled = false;
	const cached = peek_track_animated_artwork(track);
	if (cached !== undefined) {
		listener(cached);
	}
	resolve_track_animated_artwork(track, { prefetch_videos: true })
		.then((art) => {
			if (cancelled) return;
			const id = art?.album_id ?? album_id_of_track(track);
			if (id) attach(id);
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
					const id = art?.album_id ?? album_id_of_track(track);
					if (id) attach(id);
					listener(art);
				})
				.catch(catch_log);
		}
	});

	return () => {
		cancelled = true;
		unsub_album?.();
		unsub_pref();
	};
}
