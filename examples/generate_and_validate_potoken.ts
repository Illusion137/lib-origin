import "dotenv/config";
import { catch_log } from "@common/utils/error_util";
import { TimeLog } from "@common/time_log";
import { base64ToU8 } from "bgutils-js/utils";
import { WebPoMinter } from "bgutils-js/webpo";
import type { WebPoSignalOutput } from "bgutils-js/shared-types";
import { YouTubeSession } from "@origin/youtube/session";
import { PoToken } from "@origin/youtube/potoken";
import { PoTokenInspect } from "@origin/youtube/potoken_inspect";
import { WebPoCodec } from "@origin/youtube/webpo_codec";
import { botguard_solver_config, type BotGuardWebPo, type BotGuardInnerData } from "@native/botguard_solver/botguard_solver.base";
import { load_native_botguard } from "@native/botguard_solver/botguard_solver";

const VIDEO_ID = "wf4kRfGzflo";

async function main__generate_and_validate_potoken() {
    botguard_solver_config.deep_diagnostics = true;
    YouTubeSession.preload_cookies();
    const botguard = await YouTubeSession.get_botguard({});
    const solver = await load_native_botguard();

    const web_po_signal_output: WebPoSignalOutput = [];
    const botguard_response = await TimeLog.log_fn_async("botguard snapshot", async () =>
        await botguard.run<BotGuardWebPo>(solver, {
            content_binding: () => ({ webPoSignalOutput: web_po_signal_output }),
            atn_page_url: "https://www.youtube.com",
            engagement_type: "ENGAGEMENT_TYPE_UNKNOWN",
            ids: []
        })
    );

    const decoded_response = WebPoCodec.decode_botguard_response(botguard_response.web_response);
    if (typeof decoded_response === "string") throw new Error(`invalid botguard response: ${decoded_response}`);
    console.log("botguard response:", {
        length: botguard_response.web_response.length,
        marker_ok: decoded_response.markerOk,
        body_bytes: decoded_response.body.length
    });
    if (!decoded_response.markerOk) throw new Error("botguard response marker check failed");

    const event_id = botguard_response.challenge.bg_challenge.ytcfg?.EVENT_ID;
    const inner_data = (web_po_signal_output as unknown as { innerData?: BotGuardInnerData }).innerData;
    const ytcfg_reads = inner_data?.ytcfg_reads ?? [];
    console.log("inner_data:", {
        response: inner_data?.response,
        event_id: event_id ?? "(missing → encoded as TUhL7wundefined)",
        ytcfg_fields_read_by_vm: ytcfg_reads,
        environment: inner_data?.environment
    });
    if (typeof event_id !== "string" || event_id.length === 0) console.warn("⚠ EVENT_ID is missing; this snapshot will likely be rejected at playback even though local checks pass");
    const unexpected_reads = ytcfg_reads.filter(field => field !== "EVENT_ID" && field !== "<enumerate>");
    if (unexpected_reads.length > 0) console.warn(`⚠ VM read ytcfg fields beyond EVENT_ID: ${unexpected_reads.join(", ")} — YouTube may have added new ytcfg checks worth investigating`);

    const integrity_data = await PoToken.genit_token_integrity_data(botguard_response.web_response);
    if ("error" in integrity_data) throw integrity_data.error;
    if (integrity_data.integrityToken === undefined) throw new Error("GenerateIT returned no integrity token");

    const cipher = await solver.extract_inner_key?.(botguard_response.challenge.bg_challenge);
    console.log("inner cipher:", cipher ? { key: cipher.key, delta: `0x${(cipher.delta >>> 0).toString(16)}`, rounds: cipher.rounds } : "unavailable (identifier check will be skipped)");

    const minter = await WebPoMinter.create(integrity_data, web_po_signal_output);
    const po_token = await minter.mintAsWebsafeString(VIDEO_ID);
    console.log("po_token:", po_token);

    const structural_error = PoTokenInspect.inspect(po_token, VIDEO_ID);
    if (structural_error !== undefined) throw new Error(`structural precheck failed: ${structural_error}`);

    const validation = WebPoCodec.validate_token(po_token, {
        cipher,
        expectedBinding: VIDEO_ID,
        expectedIntegrityToken: base64ToU8(integrity_data.integrityToken)
    });
    console.log("validation:", {
        ok: validation.ok,
        error: validation.error,
        counter: validation.decoded?.counter,
        identifier: validation.identifier,
        identifier_matches: validation.identifierMatched,
        integrity_token_matches: validation.integrityTokenMatched,
        decoded: validation.decoded
    });
    if (!validation.ok) throw new Error(`potoken validation failed: ${validation.error}`);

    console.log(`✓ botguard response and po_token for ${VIDEO_ID} are valid`);
}

main__generate_and_validate_potoken().catch(catch_log);
