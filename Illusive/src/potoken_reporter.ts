import * as Sentry from '@sentry/react-native';
import { breadcrumb } from '@common/sentry_error_handler';
import { catch_log } from '@common/utils/error_util';
import { CookieJar } from '@common/utils/cookie_util';
import { PoTokenInspect } from '@origin/youtube/potoken_inspect';
import { getHeaders, USER_AGENT as BGUTILS_USER_AGENT } from 'bgutils-js/utils';
import { YouTubeDL } from '@origin/youtube/youtube_dl';
import { artist_string } from '@illusive/illusive_utils';
import type { Track } from '@illusive/types';

const POTOKEN_ERROR_PATTERN = /attestation|protection|po.?token/i;
let player_user_agent: string | undefined;

function cookie_report(cookie: string | undefined) {
	if (cookie === undefined || cookie === '') return { present: false };
	const cookies = CookieJar.fromString(cookie).getCookies().map(entry => entry.getData());
	return {
		present: true,
		count: cookies.length,
		header: cookie,
		cookies: Object.fromEntries(cookies.map(entry => [entry.name, entry.value]))
	};
}

function session_report(session: YouTubeDL.SessionSnapshot) {
	return { ...session, cookie: cookie_report(session.cookie) };
}

function user_agents_report(snapshot: YouTubeDL.DebugSnapshot | undefined) {
	const navigator_user_agent = typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string' ? navigator.userAgent : undefined;
	const genit_headers: Record<string, string> = getHeaders();
	return {
		challenge_fetch: snapshot?.potoken_session.user_agent,
		botguard_navigator: navigator_user_agent ?? BGUTILS_USER_AGENT,
		botguard_navigator_source: navigator_user_agent !== undefined ? 'navigator' : 'bgutils jsdom',
		generate_it: genit_headers['user-agent'] ?? navigator_user_agent ?? 'platform default',
		interpreter_fetch: 'platform default',
		sabr_session: snapshot?.sabr_session.user_agent,
		track_player: player_user_agent
	};
}

function session_headers(name: string, session: YouTubeDL.SessionSnapshot) {
	return [
		`# ${name} (${session.client_name} ${session.client_version}, player ${session.player_id ?? 'none'})`,
		`User-Agent: ${session.user_agent ?? ''}`,
		`X-Goog-Visitor-Id: ${session.visitor_data ?? ''}`,
		`Cookie: ${session.cookie ?? ''}`
	].join('\n');
}

function potoken_context(record: PoTokenInspect.MintRecord | undefined) {
	const minter = record?.minter ?? PoTokenInspect.minter_diagnostics();
	return {
		po_token: record?.po_token,
		content_binding: record?.content_binding,
		minted_at: record ? new Date(record.minted_at).toISOString() : undefined,
		precheck_error: record?.precheck_error,
		minter_created_at: minter ? new Date(minter.created_at).toISOString() : undefined,
		minter_age_secs: minter ? Math.round((Date.now() - minter.created_at) / 1000) : undefined,
		integrity_token: minter?.integrity_token,
		estimated_ttl_secs: minter?.estimated_ttl_secs,
		mint_refresh_threshold: minter?.mint_refresh_threshold,
		has_websafe_fallback: minter?.has_websafe_fallback,
		event_id: minter?.event_id,
		datasync_id: minter?.ytcfg?.DATASYNC_ID,
		global_name: minter?.global_name,
		interpreter_hash: minter?.interpreter_hash,
		interpreter_url: minter?.interpreter_url,
		botguard_response_length: minter?.botguard_response_length
	};
}

function track_context(track: Track | undefined, video_id: string | undefined) {
	if (track === undefined) return { none: true };
	return { uid: track.uid, title: track.title, artist: artist_string(track), youtube_id: track.youtube_id, matches_video: track.youtube_id === video_id };
}

async function report_bad_potoken(reason: string, video_id: string | undefined, record: PoTokenInspect.MintRecord | undefined, track: Track | undefined, details: Record<string, unknown> = {}) {
	const snapshot = await YouTubeDL.debug_snapshot();
	const sessions = 'error' in snapshot ? { snapshot_error: snapshot.error.message } : { potoken_session: session_report(snapshot.potoken_session), sabr_session: session_report(snapshot.sabr_session) };
	const minter = record?.minter ?? PoTokenInspect.minter_diagnostics();
	const potoken = potoken_context(record);
	const ytcfg = minter?.ytcfg;
	const user_agents = user_agents_report('error' in snapshot ? undefined : snapshot);

	Sentry.withScope((scope) => {
		scope.setUser({ ...scope.getUser(), ip_address: '{{auto}}' });
		scope.setTags({
			potoken_reason: reason,
			video_id: video_id ?? 'unknown',
			youtubei_version: 'error' in snapshot ? 'unknown' : snapshot.youtubei_version,
			player_id: 'error' in snapshot ? 'unknown' : snapshot.sabr_session.player_id ?? 'none',
			client_version: 'error' in snapshot ? 'unknown' : snapshot.sabr_session.client_version,
			logged_in: 'error' in snapshot ? 'unknown' : String(snapshot.sabr_session.logged_in)
		});
		scope.setContext('potoken', potoken);
		scope.setContext('potoken_details', details);
		scope.setContext('active_track', track_context(track, video_id));
		scope.setContext('youtube_sessions', sessions);
		scope.setContext('user_agents', user_agents);
		scope.addAttachment({
			filename: 'potoken_report.json',
			contentType: 'application/json',
			data: JSON.stringify({ reason, video_id, details, potoken, user_agents, sessions, ytcfg }, null, 2)
		});
		if (!('error' in snapshot)) scope.addAttachment({
			filename: 'cookies.txt',
			contentType: 'text/plain',
			data: `${session_headers('potoken session', snapshot.potoken_session)}\n\n${session_headers('sabr session', snapshot.sabr_session)}\n`
		});
		if (ytcfg !== undefined) scope.addAttachment({ filename: 'ytcfg.json', contentType: 'application/json', data: JSON.stringify(ytcfg, null, 2) });
		Sentry.captureMessage(`Bad PO token: ${reason}`, 'warning');
	});
}

export function observe_potoken_failures(active_track: () => Track | undefined, track_player_user_agent: string): () => void {
	player_user_agent = track_player_user_agent;
	const report = (reason: string, video_id: string | undefined, record: PoTokenInspect.MintRecord | undefined, details?: Record<string, unknown>) => {
		report_bad_potoken(reason, video_id, record, active_track(), details).catch(catch_log);
	};
	return PoTokenInspect.observe((event) => {
		switch (event.type) {
			case 'minter_created':
				breadcrumb('potoken', 'minter created', { ttl: event.minter.estimated_ttl_secs, event_id: event.minter.event_id, global_name: event.minter.global_name, websafe_fallback: event.minter.has_websafe_fallback });
				return;
			case 'minted':
				breadcrumb('potoken', 'minted', { video_id: event.record.content_binding, precheck_error: event.record.precheck_error });
				if (event.record.precheck_error !== undefined) report('precheck_failed', event.record.content_binding, event.record);
				return;
			case 'rejected':
				report('rejected_by_server', event.content_binding, event.record, { attempt: event.attempt });
				return;
			case 'mint_failed':
				report('mint_failed', event.content_binding, PoTokenInspect.last_mint(event.content_binding), { error: event.error });
				return;
			case 'minter_failed':
				report('minter_failed', active_track()?.youtube_id, undefined, { error: event.error });
		}
	});
}

export function report_playback_error_potoken(data: unknown, track: Track | undefined) {
	const serialized = JSON.stringify(data);
	if (!POTOKEN_ERROR_PATTERN.test(serialized)) return;
	const video_id = track?.youtube_id;
	report_bad_potoken('playback_error', video_id, video_id === undefined ? undefined : PoTokenInspect.last_mint(video_id), track, { playback_error: serialized }).catch(catch_log);
}
