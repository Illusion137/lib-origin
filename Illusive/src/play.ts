import { alerts } from '@native/alerts/alerts';
import { is_empty, random_of, shuffle_array } from '@common/utils/util';
import { Constants } from '@illusive/constants';
import { Illusive } from '@illusive/illusive';
import { Prefs } from '@illusive/prefs';
import type { Track } from '@illusive/types';
import { alert_error } from '@illusive/illusi/src/alert';
import { illusive_track_to_track_player_track, insert_track_into_player_queue, upcoming_track_count, wait_for_active_track } from '@illusive/track_player_service';
import { shareplay_add } from '@illusive/shareplay';
import { default_playlists } from '@illusive/default_playlists';
import { GLOBALS } from '@illusive/globals';
import { SQLPlaylists } from '@illusive/sql/sql_playlists';
import { SQLTracks } from '@illusive/sql/sql_tracks';
import { catch_log } from '@common/utils/error_util';

export async function filter_play_tracks(start_track: Track, tracks: Track[], playlist_name: string, force_order?: boolean) {
	if (tracks.length === 0) return [];
	if (!GLOBALS.global_var.can_play_again_mutex || !is_empty(start_track.imported_id) || !is_empty(start_track.media_uri)) {
		GLOBALS.global_var.can_play_again_mutex = true;
		const known_playlist_names = Prefs.get_pref('only_play_downloaded')
			? (await SQLPlaylists.all_playlists_names())
					.map(({ title }) => title)
					.concat(default_playlists.map(({ name }) => name), ['My Library'])
			: [];
		if (Prefs.get_pref('only_play_downloaded') && known_playlist_names.includes(playlist_name)) {
			tracks = tracks.filter(item => !is_empty(item.media_uri));
		}
		if (tracks.length > 0)
			tracks = Illusive.shuffle_tracks(force_order ? 'ORDER' : Prefs.get_pref('always_shuffle') ? 'SHUFFLE' : 'ORDER', tracks, start_track);
		GLOBALS.global_var.can_play_again_mutex = false;
		return tracks;
	} else {
		alerts().haptic_notification('WARNING').catch(catch_log);
		return [];
	}
}
export async function play_shuffle(tracks: Track[], from: string) {
	const shuffled_tracks = Illusive.shuffle_tracks('SHUFFLE', [...tracks]);
	if (shuffled_tracks.length === 0) { return; }
	GLOBALS.global_var.play_tracks(shuffled_tracks[0], shuffled_tracks, from);
}
export async function push_track_to_playing_queue(track_data: Track) {
	await insert_track_into_player_queue(track_data, 1 + GLOBALS.global_var.playing_queue.length);
	await alerts().haptic_notification('SUCCESS');
}
export async function push_tracks_to_playing_queue(tracks: Track[]) {
	for (const track of tracks) {
		if (!await insert_track_into_player_queue(track, 1 + GLOBALS.global_var.playing_queue.length)) break;
	}
	await alerts().haptic_notification('SUCCESS');
}
export async function play_track_next(track_data: Track) {
	await insert_track_into_player_queue(track_data, 1);
	await alerts().haptic_notification('SUCCESS');
}
export async function play_tracks_next(tracks: Track[]) {
	for (const [i, track] of tracks.entries()) {
		if (!await insert_track_into_player_queue(track, i + 1)) break;
	}
	await alerts().haptic_notification('SUCCESS');
}
export async function sprinkle_into_queue(tracks: Track[]) {
	let position = 0;
	let upcoming = upcoming_track_count();
	for (const insert_track of shuffle_array(tracks)) {
		position += random_of([1, 1, 2, 2, 2, 3]) + 1;
		if (position > upcoming) break;
		if (!await insert_track_into_player_queue(insert_track, position, false)) break;
		upcoming++;
	}
	await alerts().haptic_notification('SUCCESS');
}
export async function add_to_shareplay(track: Track) {
	const result = await shareplay_add([illusive_track_to_track_player_track(track.playback === undefined ? SQLTracks.add_playback_saved_data_to_track(track) : track)]);
	if (result !== undefined && 'error' in result) {
		alert_error(result);
		return;
	}
	GLOBALS.global_var.bottom_alert(`Added "${track.title}" to SharePlay`, 'GOOD');
}
export async function play_mix(track_data: Track, from: string) {
	if (is_empty(from)) {
		alert_error({ error: new Error('Play Mix: from is empty') });
		return;
	}
	GLOBALS.global_var.play_tracks(track_data, [track_data], from);
	(async () => {
		const track_mix = await Illusive.get_track_mix(track_data);
		if ('error' in track_mix) {
			alert_error(track_mix);
			return;
		}
		const mix_tracks = SQLTracks.add_playback_saved_data_to_tracks(track_mix.tracks).filter(track => track.uid !== track_data.uid);
		if (!await wait_for_active_track(track_data.uid)) return;
		for (const mix_track of mix_tracks) {
			if (!await insert_track_into_player_queue(mix_track, upcoming_track_count() + 1, false)) break;
		}
	})().catch(error => alert_error({ error: error as Error }));
}
export async function play(track_data: Track, from: string, track_callback: () => Track[], force_order?: boolean) {
	if (from === Constants.illusi_mix_from) await play_mix(track_data, from);
	else GLOBALS.global_var.play_tracks(track_data, track_callback(), from, force_order);
}
