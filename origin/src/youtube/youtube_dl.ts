import { catch_error_log, generror, generror_catch } from '@common/utils/error_util';
import { parse_runs } from '@common/utils/parse_util';
import type Innertube from 'youtubei.js';
import { Constants, Platform, YTNodes, type ClientType, type IPlayerResponse, type Types } from 'youtubei.js';
import { buildSabrFormat } from 'googlevideo/utils';
import type { PromiseResult, ResponseError } from '@common/types';
import { urlid } from '@common/utils/util';
import { retry_result } from '@common/utils/retry_util';
import type { ClientInfo, ReloadPlaybackContext } from 'googlevideo/protos';
import { jseval, load_native_jseval } from '@native/jseval/jseval';
import { createColdStartToken } from 'bgutils-js/webpo';
import { PoToken, type PoTokenResult } from './potoken';
import type { SabrFormat } from 'googlevideo/shared-types';
import { YouTubeSession } from '@origin/youtube/session';
import type { CookieJar } from '@common/utils/cookie_util';
import { reinterpret_cast } from '@common/cast';
import type { SabrStreamConfig } from 'googlevideo/sabr-stream';
import { version as YOUTUBEI_VERSION } from 'youtubei.js/package.json';
import { preload_native_botguard } from '@native/botguard_solver/botguard_solver';
import { load_native_botguard } from '@native/botguard_solver/botguard_solver';

export type VideoInfo = Awaited<ReturnType<Innertube['getInfo']>>;
export interface ExtendedSabrStreamConfig extends SabrStreamConfig {
	cookie?: string;
	duration: number;
	poToken: string;
}

Platform.shim.eval = async (data: Types.BuildScriptResult, _: Record<string, Types.VMPrimative>) => {
	return jseval().eval_in_webview(data.output);
};

export namespace YouTubeDL {
	export interface Chapter { title: string; start_time: number }
	let preloaded_cookies: string | undefined;

	const SABR_PLAYER_USER_AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

	const UNAVAILABLE_ERROR_NAME = 'YouTubeUnavailableError';
	const UNAVAILABLE_STATUSES = new Set(['ERROR', 'UNPLAYABLE']);
	const AGE_RESTRICTED_ERROR_NAME = 'YouTubeAgeRestrictedError';

	export function is_unavailable_error(error: ResponseError) {
		return error.error.name === UNAVAILABLE_ERROR_NAME;
	}

	export function is_age_restricted_error(error: ResponseError) {
		return error.error.name === AGE_RESTRICTED_ERROR_NAME;
	}

	function is_age_restricted_status(status: string, reason: string) {
		return status === 'LOGIN_REQUIRED' && /\bage\b/i.test(reason);
	}

	function age_restricted_error(video_id: string, reason: string): ResponseError {
		const response_error = generror(`YouTube video is age restricted and can't be played without signing in to YouTube with an age-verified account (${reason})`, 'NONE', { video_id });
		response_error.error.name = AGE_RESTRICTED_ERROR_NAME;
		return response_error;
	}

	function is_unavailable_status(status: string, reason: string) {
		return UNAVAILABLE_STATUSES.has(status) || (status === 'LOGIN_REQUIRED' && /private/i.test(reason));
	}

	function unavailable_error(video_id: string, status: string, reason: string): ResponseError {
		const response_error = generror(`YouTube video unavailable: ${status} ${reason}`, 'LOW', { video_id });
		response_error.error.name = UNAVAILABLE_ERROR_NAME;
		return response_error;
	}

	export function preload_cookies(cookie?: string) {
		preloaded_cookies = cookie ?? (typeof process !== 'undefined' ? process?.env?.YOUTUBE_COOKIE_JAR : undefined);
		YouTubeSession.preload_cookies(cookie);
	}

	export async function preload_botguard() {
		await preload_native_botguard();
	}

	function session_opts(cookie?: string): YouTubeSession.Opts {
		const resolved = cookie ?? preloaded_cookies;
		if (resolved === undefined) return {};
		return { cookie_jar: reinterpret_cast<CookieJar>({ toString: () => resolved }) };
	}

	export async function get_innertube_client(client_type?: ClientType, cookie?: string): Promise<Innertube> {
		await load_native_jseval();
		await load_native_botguard();
		return await YouTubeSession.get(session_opts(cookie), client_type, { retrieve_player: true });
	}

	async function get_sabr_client(cookie?: string): Promise<Innertube> {
		await load_native_jseval();
		await load_native_botguard();
		return await YouTubeSession.get(session_opts(cookie), undefined, { retrieve_player: true, user_agent: SABR_PLAYER_USER_AGENT });
	}

	export interface SessionSnapshot {
		client_name: string;
		client_version: string;
		user_agent?: string;
		visitor_data?: string;
		logged_in: boolean;
		account_index: number;
		lang: string;
		player_id?: string;
		signature_timestamp?: number;
		cookie?: string;
	}
	export interface DebugSnapshot {
		youtubei_version: string;
		potoken_session: SessionSnapshot;
		sabr_session: SessionSnapshot;
	}

	function session_snapshot(client: Innertube): SessionSnapshot {
		const session = client.session;
		return {
			client_name: session.client_name,
			client_version: session.client_version,
			user_agent: session.user_agent ?? session.context.client.userAgent,
			visitor_data: session.context.client.visitorData,
			logged_in: session.logged_in,
			account_index: session.account_index,
			lang: session.lang,
			player_id: session.player?.player_id,
			signature_timestamp: session.player?.signature_timestamp,
			cookie: session.cookie
		};
	}

	export async function debug_snapshot(): PromiseResult<DebugSnapshot> {
		try {
			const [potoken_client, sabr_client] = await Promise.all([get_innertube_client(), get_sabr_client()]);
			return { youtubei_version: YOUTUBEI_VERSION, potoken_session: session_snapshot(potoken_client), sabr_session: session_snapshot(sabr_client) };
		} catch (error) {
			return generror_catch(error, 'Failed to snapshot YouTube sessions', 'LOW');
		}
	}

	export function get_chapters(info: VideoInfo) {
		const markers_map = info?.player_overlays?.decorated_player_bar?.player_bar?.markers_map;
		const marker = Array.isArray(markers_map) && markers_map.find(mark => mark.value && Array.isArray(mark.value.chapters));
		if (!marker) return [];
		const chapters = marker.value.chapters;

		return (chapters?.map((chapter: any) => ({
			title: parse_runs(chapter.chapterRenderer.title),
			start_time: chapter.chapterRenderer.timeRangeStartMillis / 1000
		})) ?? []) as Chapter[];
	}

	function generate_placeholder_potoken(content_binding: string) {
		return createColdStartToken(content_binding);
	}
	export async function fetch_potoken(content_binding: string): PromiseResult<PoTokenResult> {
		const client = await get_innertube_client();
		return PoToken.generate_potoken(client.botguard, content_binding);
	}
	export async function fetch_potoken_bytes(content_binding: string): Promise<Uint8Array> {
		const client = await get_innertube_client();
		const po_token = await PoToken.generate_potoken_bytes(client.botguard, content_binding);
		if ('error' in po_token) return new Uint8Array();
		return po_token;
	}

	export async function make_player_request(innertube: Innertube, videoId: string, reload_playback_context?: ReloadPlaybackContext): Promise<IPlayerResponse> {
		const watch_endpoint = new YTNodes.NavigationEndpoint({ watchEndpoint: { videoId } });
		const extra_args: Record<string, any> = {
			playbackContext: {
				contentPlaybackContext: {
					vis: 0,
					splay: false,
					lactMilliseconds: '-1',
					signatureTimestamp: innertube.session.player?.signature_timestamp
				}
			},
			contentCheckOk: true,
			racyCheckOk: true
		};

		if (reload_playback_context) extra_args.playbackContext.reloadPlaybackContext = reload_playback_context;
		return await watch_endpoint.call<IPlayerResponse>(innertube.actions, { ...extra_args, parse: true });
	}

	export async function get_streaming_data(video_id: string) {
		const client = await get_sabr_client();
		const player = await make_player_request(client, video_id);
		return { streaming_data: player.streaming_data, placeholder_token: generate_placeholder_potoken(video_id) };
	}

	export async function resolve_sabr_info(video_id: string): Promise<ExtendedSabrStreamConfig | ResponseError> {
		const try_resolve_sabr_info = async () => {
			try { return await resolve_sabr_info_attempt(video_id); } catch (error) { return generror_catch(error, 'resolve_sabr_info attempt failed', 'LOW', { video_id }); }
		};
		const result = await retry_result<ExtendedSabrStreamConfig>(try_resolve_sabr_info, { wait_for_network: true });
		if (typeof result === 'object' && result !== null && 'error' in result) {
			if (is_age_restricted_error(result) || is_unavailable_error(result)) return result;
			return generror_catch(result.error, 'Failed to resolve SABR URL', 'CRITICAL', { video_id });
		}
		return result;
	}

	async function resolve_sabr_info_attempt(video_id: string): Promise<ExtendedSabrStreamConfig | ResponseError> {
		video_id = urlid(video_id, 'youtube.com/', 'playlist?list=', 'watch?v=', /&.+/);
		const client = await get_sabr_client();
		fetch_potoken_bytes(video_id).catch(catch_error_log);

		const player_response = await make_player_request(client, video_id);
		const playability_status = player_response.playability_status;
		if (playability_status !== undefined && is_age_restricted_status(playability_status.status, playability_status.reason ?? ''))
			return age_restricted_error(video_id, playability_status.reason ?? '');
		if (playability_status !== undefined && is_unavailable_status(playability_status.status, playability_status.reason ?? ''))
			return unavailable_error(video_id, playability_status.status, playability_status.reason ?? '');

		const video_playback_ustreamer_config = player_response.player_config?.media_common_config.media_ustreamer_request_config?.video_playback_ustreamer_config;
		if (video_playback_ustreamer_config === undefined) return generror('ustreamerConfig not found', 'LOW', { video_id, player_response });

		const sabr_server_url = await client.session.player?.decipher(player_response.streaming_data?.server_abr_streaming_url);
		if (sabr_server_url === undefined) return generror('serverAbrStreamingUrl not found', 'LOW', { video_id, player_response });

		const all_formats: SabrFormat[] = (player_response.streaming_data?.adaptive_formats ?? [])

			.map((f: any) => {
				const format = buildSabrFormat(f);
				return { ...format, language: format.language ?? undefined };
			});

		const ctx = client.session.context.client;
		const client_name_id = parseInt(
			(Constants.CLIENT_NAME_IDS as Record<string, string>)[ctx.clientName] ?? '1'
		);
		const client_info: ClientInfo = {
			clientName: client_name_id,
			clientVersion: ctx.clientVersion
		};

		let mint_requests = 0;
		return {
			videoId: video_id,
			serverAbrStreamingUrl: sabr_server_url,
			videoPlaybackUstreamerConfig: video_playback_ustreamer_config,
			formats: all_formats,
			poToken: generate_placeholder_potoken(video_id),
			clientInfo: client_info,
			cookie: client.session.cookie,
			duration: player_response.video_details?.duration ?? 0,
			callbacks: {
				onMintPoToken: async () => {
					mint_requests += 1;
					if (mint_requests > 1) PoToken.report_rejection(video_id, mint_requests - 1);
					return fetch_potoken_bytes(video_id);
				},
				onReloadPlayerResponse: async (playback_context) => {
					const client = await get_sabr_client();
					const player_response = await make_player_request(client, video_id, playback_context);
					const server_abr_streaming_url = await client.session.player?.decipher(player_response.streaming_data?.server_abr_streaming_url);
					const video_playback_ustreamer_config = player_response.player_config?.media_common_config.media_ustreamer_request_config?.video_playback_ustreamer_config;

					return {
						videoPlaybackUstreamerConfig: video_playback_ustreamer_config ?? '',
						serverAbrStreamingUrl: server_abr_streaming_url ?? ''
					};
				}
			}
		};
	}
}
