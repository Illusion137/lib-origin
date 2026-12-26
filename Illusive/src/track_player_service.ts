import { is_empty, recreate } from '@common/utils/util';
import type { PromiseResult } from '@common/types';
import { Constants } from '@illusive/constants';
import { Illusive } from '@illusive/illusive';
import type { ISOString, Track } from '@illusive/types';
import { alert_trackplayer_error } from '@illusive/illusi/src/alert';
import { handle_new_track_data } from '@illusive/downloader';
import { artist_string } from '@illusive/illusive_utils';
import { GLOBALS } from '@illusive/globals';
import { SQLfs } from '@illusive/sql/sql_fs';
import { SQLBackpack } from '@illusive/sql/sql_backpack';
import { resolved_artwork } from '@illusive/artwork';
import {
	is_synced_animated_artwork, peek_track_animated_artwork, resolve_track_animated_artwork, subscribe_track_animated_artwork,
	type ResolvedAnimatedArtwork
} from '@illusive/animated_artwork';
import { SQLRecentlyPlayed } from '@illusive/sql/sql_recently_played';
import { SQLTracks } from '@illusive/sql/sql_tracks';
import { Prefs } from './prefs';
import { catch_log } from '@common/utils/error_util';
import { SQLTrackPlays } from './sql/sql_track_plays';
import { YouTubeDL } from '@origin/youtube/youtube_dl';
import { reinterpret_cast } from '@common/cast';
import type { Artwork, Track as EPTrack, QueuedTrack, SabrStreamingInfo, StreamingInfo } from 'react-native-everything-player';
import { track_store } from './stores/track_store';
import { Illusi } from '@origin/illusi/illusi';
import { RequestQueue } from './db/sync/request_queue';
import { shareplay_active, shareplay_add, shareplay_guest } from './shareplay';
import EverythingPlayer, { AppKilledPlaybackBehavior, Capability, EQUALIZER_FREQUENCIES, Event, RepeatMode } from 'react-native-everything-player';

const TRACK_PLAYER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';

export let trackplayer_has_been_setup = false;

function has_duration(seconds: number | undefined): seconds is number {
	return seconds !== undefined && Number.isFinite(seconds) && seconds > 0;
}

/** Saves a length the player measured for a track that had none, locally and on the Illusi server */
async function record_playback_duration(track: Track, seconds: number) {
	await SQLTracks.update_track_duration(track.uid, seconds);
	if (!track.illusi_id || Illusi.get_session() === null) return;
	const result = await RequestQueue.send('duration_report', track.illusi_id, { duration_ms: Math.round(seconds * 1000), source: is_empty(track.media_uri) ? 'service' : 'download' });
	if (result !== null && Illusi.is_error(result)) catch_log(result.error);
}

export function watch_playback_duration(track: Track, index: number, on_duration: (seconds: number) => void): () => void {
	if (has_duration(track.duration)) return () => {};
	const subscription = EverythingPlayer.addEventListener(Event.PlaybackProgressUpdated, (data) => {
		if (data.track !== index || !has_duration(data.duration)) return;
		subscription.remove();
		const seconds = data.duration;
		track.duration = seconds;
		try {
			EverythingPlayer.updateMetadataForTrack(index, { duration: seconds });
		} catch (error) { catch_log(error); }
		record_playback_duration(track, seconds).catch(catch_log);
		on_duration(seconds);
	});
	return () => subscription.remove();
}

export function track_of_queued(queued: QueuedTrack): Track {
	const other = reinterpret_cast<Track | undefined>(queued.otherData);
	if (other !== undefined) return other;
	return track_store.getState().tracks_by_uid.get(queued.id) ?? {
		uid: queued.id,
		title: queued.title,
		artists: queued.artist ? [{ name: queued.artist, uri: null }] : [],
		album: queued.album ? { name: queued.album, uri: null } : undefined,
		duration: queued.duration ?? NaN,
		artwork_url: typeof queued.artwork === 'string' ? queued.artwork : undefined
	};
}

export function queue_tracks(): Track[] {
	try {
		return EverythingPlayer.getQueue().map(track_of_queued);
	} catch {
		return [];
	}
}

export function active_track_index(): number | undefined {
	try {
		return EverythingPlayer.getActiveTrackIndex() ?? undefined;
	} catch {
		return undefined;
	}
}

export function queue_track(index: number | undefined): Track | undefined {
	if (index === undefined) return undefined;
	return queue_tracks()[index];
}

export function active_track(): Track | undefined {
	return queue_track(active_track_index());
}

const PRESET_FREQUENCIES = [60, 150, 400, 1000, 2400, 15000];

/** A preset resampled onto the player's bands, interpolating along log frequency */
export function equalizer_bands(preset: Prefs.EqualizerPreset): number[] {
	const gains: readonly number[] = Prefs.equalizer_presets[preset] ?? Prefs.equalizer_presets.Default;
	const logs = PRESET_FREQUENCIES.map(Math.log);
	return EQUALIZER_FREQUENCIES.map((frequency) => {
		const x = Math.log(frequency);
		const upper = logs.findIndex(log => log >= x);
		if (upper === 0) return gains[0];
		if (upper === -1) return gains[gains.length - 1];
		const t = (x - logs[upper - 1]) / (logs[upper] - logs[upper - 1]);
		return gains[upper - 1] + (gains[upper] - gains[upper - 1]) * t;
	});
}

export async function setup_track_player(): Promise<boolean> {
	const playing_tracks = queue_tracks();
	if (playing_tracks.length > 0) {
		GLOBALS.global_var.past_playing_tracks = playing_tracks;
		GLOBALS.global_var.past_track_index = active_track_index() ?? 0;
	}
	if (EverythingPlayer.isSetup()) {
		trackplayer_has_been_setup = true;
		return true;
	}
	await EverythingPlayer.setupPlayer({ enableVideo: false, sabrPoolAhead: 1, autoHandleRemoteEvents: false });
	trackplayer_has_been_setup = true;
	await EverythingPlayer.updateOptions({
		android: {
			appKilledPlaybackBehavior: AppKilledPlaybackBehavior.StopPlaybackAndRemoveNotification
		},
		capabilities: [
			Capability.Play,
			Capability.Pause,
			Capability.SkipToNext,
			Capability.SkipToPrevious,
			Capability.SeekTo,
			Capability.PlayFromSearch
		],
		progressUpdateEventInterval: 1,
		djCrossfade: true
	});
	EverythingPlayer.setRepeatMode(RepeatMode.Off);
	EverythingPlayer.setEqualizer(equalizer_bands(Prefs.get_pref('equalizer_preset')));
	EverythingPlayer.setCrossFade(Prefs.get_pref('crossfade'));
	return true;
}

export async function save_past_queue() {
	const index = active_track_index();
	if (index === undefined) return;
	await Prefs.save_pref('past_queue', { index, tracks: queue_tracks().map(track => ({ ...track, playback: undefined, downloading_data: undefined })) });
}

const queue_modified_listeners = new Set<() => void>();
export function subscribe_track_player_queue_modified(listener: () => void): () => void {
	queue_modified_listeners.add(listener);
	return () => { queue_modified_listeners.delete(listener); };
}

export async function on_modify_track_player_queue() {
	await save_past_queue();
	for (const listener of queue_modified_listeners) {
		try { listener(); } catch { }
	}
}

export function upcoming_track_count(): number {
	const index = active_track_index();
	if (index === undefined) return 0;
	return Math.max(EverythingPlayer.getQueue().length - index - 1, 0);
}

export async function wait_for_active_track(uid: string, timeout_ms = 10_000): Promise<boolean> {
	const deadline = Date.now() + timeout_ms;
	while (Date.now() < deadline) {
		if (active_track()?.uid === uid) return true;
		await new Promise(resolve => setTimeout(resolve, 200));
	}
	return false;
}

interface ResolvedPlayback {
	track: Track;
	streaming_info: StreamingInfo;
}

async function resolve_playback(track: Track): PromiseResult<ResolvedPlayback> {
	const url_data = await Illusive.get_download_url(SQLfs.document_directory(''), track);
	if ('error' in url_data) {
		GLOBALS.global_var.bottom_alert(YouTubeDL.is_age_restricted_error(url_data) ? `"${track.title}" is age restricted on YouTube, sign in to YouTube to play it` : `Failed to play "${track.title}"`, 'WARN', url_data);
		if (YouTubeDL.is_unavailable_error(url_data)) await SQLBackpack.report_unavailable(track);
		return url_data;
	}
	const handled = await handle_new_track_data(track, url_data);
	if (!('error' in handled)) Object.assign(track, handled);
	return {
		track,
		streaming_info: url_data.sabr_params ? reinterpret_cast<SabrStreamingInfo>(url_data.sabr_params) : url_data.url
	};
}

function artwork_of(track: Track): Artwork {
	const artwork = resolved_artwork(track.playback?.artwork ?? Illusive.get_track_artwork(SQLfs.document_directory(''), track));
	return typeof artwork === 'number' ? artwork : artwork.uri;
}

/** The lock screen loops what it's given on its own clock, so artwork that plays in step with the track stays in the app */
function ep_animated_artwork(resolved: ResolvedAnimatedArtwork | null | undefined, duration_s: number | undefined): EPTrack['animatedArtwork'] {
	if (!resolved || is_synced_animated_artwork(resolved, duration_s)) return undefined;
	const out: { square?: string; tall?: string } = {};
	if (resolved.square) out.square = resolved.square.uri;
	if (resolved.tall) out.tall = resolved.tall.uri;
	return out.square || out.tall ? out : undefined;
}

function update_queue_animated_artwork(track_uid: string, resolved: ResolvedAnimatedArtwork | null | undefined) {
	try {
		const queue = EverythingPlayer.getQueue();
		for (const [i, queued] of queue.entries()) {
			if (queued.id !== track_uid) continue;
			const duration = (queued.otherData as Track | undefined)?.duration ?? queued.duration;
			EverythingPlayer.updateMetadataForTrack(i, { animatedArtwork: ep_animated_artwork(resolved, duration) });
		}
	} catch (error) {
		catch_log(error);
	}
}

let unsub_active_animated: (() => void) | undefined;

function observe_active_animated_artwork(track: Track) {
	unsub_active_animated?.();
	unsub_active_animated = subscribe_track_animated_artwork(track, (art) => {
		update_queue_animated_artwork(track.uid, art);
	});
}

function prefetch_animated_artwork_window(active_index: number) {
	for (const offset of [1, 2]) {
		const upcoming = queue_track(active_index + offset);
		if (!upcoming) continue;
		resolve_track_animated_artwork(upcoming, { prefetch_videos: true })
			.then((art) => {
				if (art) update_queue_animated_artwork(upcoming.uid, art);
			})
			.catch(catch_log);
	}
}

export function illusive_track_to_track_player_track(track: Track): EPTrack {
	let resolution: PromiseResult<ResolvedPlayback> | undefined;
	const resolve = () => resolution ??= resolve_playback(track);
	const cached_animated = peek_track_animated_artwork(track);
	return {
		id: track.uid,
		title: track.title,
		artist: artist_string(track),
		album: track.album?.name,
		artwork: artwork_of(track),
		animatedArtwork: ep_animated_artwork(cached_animated, track.duration),
		duration: has_duration(track.duration) ? track.duration : undefined,
		startTime: track.meta?.begdur,
		endTime: track.meta?.enddur,
		userAgent: TRACK_PLAYER_USER_AGENT,
		contentType: 'audio/mp4',
		headers: {},
		otherData: track,
		streamingInfo: async () => {
			const resolved = await resolve();
			if ('error' in resolved) throw resolved.error;
			return resolved.streaming_info;
		},
		upgradeArtwork: async () => {
			const resolved = await resolve();
			return artwork_of('error' in resolved ? track : resolved.track);
		}
	};
}

export function new_queue(tracks: Track[], start_index = 0) {
	GLOBALS.global_var.playing_queue = [];
	EverythingPlayer.newQueue(tracks.map(illusive_track_to_track_player_track), start_index);
	const first = tracks[start_index];
	if (first) observe_active_animated_artwork(first);
	for (const offset of [1, 2]) {
		const upcoming = tracks[start_index + offset];
		if (!upcoming) continue;
		resolve_track_animated_artwork(upcoming, { prefetch_videos: true })
			.then((art) => {
				if (art) update_queue_animated_artwork(upcoming.uid, art);
			})
			.catch(catch_log);
	}
	on_modify_track_player_queue().catch(catch_log);
}

export async function insert_track_into_player_queue(track_data: Track, plus_index: number, add_to_playing_queue = true): Promise<boolean> {
	const index = active_track_index();
	const track = recreate(track_data);
	track.playback = { artwork: track.playback?.artwork ?? 0, added: true, successful: true };
	if (shareplay_active()) {
		const added = await shareplay_add([illusive_track_to_track_player_track(track)], index === undefined ? undefined : index + plus_index);
		if (added !== undefined && 'error' in added) GLOBALS.global_var.bottom_alert('Failed to add to SharePlay queue', 'WARN', added);
		return added === undefined || !('error' in added);
	}
	if (!GLOBALS.global_var.is_playing || index === undefined) return false;
	EverythingPlayer.add(illusive_track_to_track_player_track(track), Math.min(index + plus_index, EverythingPlayer.getQueue().length));
	if (plus_index <= 2) {
		resolve_track_animated_artwork(track, { prefetch_videos: true })
			.then((art) => {
				if (art) update_queue_animated_artwork(track.uid, art);
			})
			.catch(catch_log);
	}
	if (add_to_playing_queue) GLOBALS.global_var.playing_queue.push(track.uid);
	await on_modify_track_player_queue();
	return true;
}

export async function delete_track_from_player_queue(track: Track, current_track_index: number) {
	if (shareplay_active()) {
		GLOBALS.global_var.bottom_alert('Tracks can\'t be removed during SharePlay', 'WARN');
		return;
	}
	const index = EverythingPlayer.getQueue().findIndex((queued, i) => i >= current_track_index && queued.id === track.uid);
	if (index !== -1) EverythingPlayer.remove(index);
	await on_modify_track_player_queue();
}

let updated_metadata_mutex = false;

function position_fraction(playing_track: Track, position: number) {
	return playing_track.duration > 0 ? position / playing_track.duration : 0;
}

export function get_x_threshold(playing_track: Track, threshold_percent: number) {
	if (!(playing_track.duration > 0)) return 0;
	const begdur = playing_track.meta?.begdur ?? 0;
	const enddur = playing_track.meta?.enddur ?? playing_track.duration;
	return ((begdur + ((enddur - begdur)) * threshold_percent) / playing_track.duration);
}
export function get_restart_threshold(playing_track: Track) {
	return get_x_threshold(playing_track, Constants.previous_restart_threshold);
}
export function is_in_restart_threshold(playing_track: Track, position: number) {
	return position_fraction(playing_track, position) >= get_restart_threshold(playing_track);
}
export function get_metadata_update_threshold(playing_track: Track) {
	return get_x_threshold(playing_track, Constants.update_track_threshold);
}
export function is_in_metadata_update_threshold(playing_track: Track, position: number) {
	return position_fraction(playing_track, position) >= get_metadata_update_threshold(playing_track);
}
export function get_reset_mutex_threshold(playing_track: Track) {
	return get_x_threshold(playing_track, Constants.reset_track_mutex_threshold);
}
export function is_in_reset_mutex_threshold(playing_track: Track, position: number) {
	return position_fraction(playing_track, position) <= get_reset_mutex_threshold(playing_track);
}

export async function track_player_previous() {
	if (shareplay_guest()) return;
	try {
		const index = active_track_index();
		const track = queue_track(index);
		if (!index || (track !== undefined && is_in_restart_threshold(track, EverythingPlayer.getProgress().position))) {
			EverythingPlayer.seekTo(track?.meta?.begdur ?? 0);
			updated_metadata_mutex = false;
			return;
		}
		await EverythingPlayer.skipToPrevious();
	} catch (error) { alert_trackplayer_error({ error: error as Error }); }
}

export async function track_player_next() {
	if (shareplay_guest()) return;
	try {
		await EverythingPlayer.skipToNext();
	} catch (error) { alert_trackplayer_error({ error: error as Error }); }
}

let failed_uid: string | undefined;
let failed_count = 0;

export async function track_player_on_error(data: { error: string }) {
	GLOBALS.global_var.bottom_alert(`TP: ${data.error}`, 'WARN');
	if (shareplay_active()) return;
	const index = active_track_index();
	const track = queue_track(index);
	if (index === undefined || track === undefined) return;
	failed_count = failed_uid === track.uid ? failed_count + 1 : 1;
	failed_uid = track.uid;
	if (failed_count === 1) {
		EverythingPlayer.retry();
		return;
	}
	EverythingPlayer.remove(index);
	if (failed_count <= Constants.trackplayer_max_retries) {
		EverythingPlayer.add(illusive_track_to_track_player_track(track), index);
		await EverythingPlayer.skip(index);
	}
	await on_modify_track_player_queue();
}

async function count_track_play(uid: string) {
	const track = await SQLTracks.track_from_uid(uid) as Track | undefined;
	if (track?.meta === undefined) {
		updated_metadata_mutex = false;
		return;
	}
	track.meta.plays = (track.meta.plays ?? 0) + 1;
	track.meta.last_played_date = new Date().toISOString() as ISOString;
	await SQLTracks.update_track_meta_data(track.uid, track.meta);
	await SQLTrackPlays.insert_track_play(track.uid);
}

function host_control(control: () => unknown) {
	return async () => {
		if (shareplay_guest()) return;
		await control();
	};
}

export async function playback_service() {
	EverythingPlayer.addEventListener(Event.RemoteDuck, async (_) => { return; });
	EverythingPlayer.addEventListener(Event.PlaybackError, async (data) => {
		await track_player_on_error(reinterpret_cast<{ error: string }>(data)).catch(catch_log);
	});
	EverythingPlayer.addEventListener(Event.PlaybackTrackResolveFailed, async () => {
		await on_modify_track_player_queue().catch(catch_log);
	});
	EverythingPlayer.addEventListener(Event.PlaybackActiveTrackChanged, async (data) => {
		updated_metadata_mutex = false;
		const track = queue_track(data.index);
		if (track === undefined) return;
		GLOBALS.global_var.playing_queue = [];
		observe_active_animated_artwork(track);
		if (data.index !== undefined) prefetch_animated_artwork_window(data.index);
		try {
			// TODO investigate this later
			// sample().catch(catch_log);
			await SQLRecentlyPlayed.insert_recently_played_track(track);
			await save_past_queue();
		} catch (error) { alert_trackplayer_error({ error: error as Error }); }
	});
	EverythingPlayer.addEventListener(Event.PlaybackProgressUpdated, async (data) => {
		const track = queue_track(data.track);
		if (track === undefined) return;
		if (is_in_reset_mutex_threshold(track, data.position)) {
			updated_metadata_mutex = false;
		} else if (!updated_metadata_mutex && is_in_metadata_update_threshold(track, data.position)) {
			updated_metadata_mutex = true;
			await count_track_play(track.uid).catch((error: unknown) => { updated_metadata_mutex = false; catch_log(error); });
		}
	});
	EverythingPlayer.addEventListener(Event.RemotePrevious, track_player_previous);
	EverythingPlayer.addEventListener(Event.RemoteNext, track_player_next);
	EverythingPlayer.addEventListener(Event.RemotePause, host_control(() => EverythingPlayer.pause()));
	EverythingPlayer.addEventListener(Event.RemotePlay, host_control(() => EverythingPlayer.play()));
	EverythingPlayer.addEventListener(Event.RemoteSeek, async (data) => {
		if (!shareplay_guest()) EverythingPlayer.seekTo(data.position);
	});
}
