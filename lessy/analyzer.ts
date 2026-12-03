import type { PromiseResult, ResponseSuccess } from "@common/types";
import { distance_m, METERS_PER_MILE, type LatLon } from "@common/utils/geo_util";
import { Lessy } from "./lessy";
import { RoutePath } from "./route_path";
import { Timetable } from "./timetable";

export namespace Analyzer {
    export const STOP_RADIUS_M = 40;
    export const SLOT_MINUTES = 15;
    export const NEAR_TERM_MINUTES = 20;
    export const HISTORY_DAYS = 56;
    export const MAX_SNAPSHOT_GAP_MINUTES = 5;
    export const MAX_HEADWAY_MINUTES = 120;
    export const DEFAULT_SPEED_MPH = 12;
    // Dwell is modelled as P(bus stops) × how long it stays when it does. Mountain Line skips stops nobody
    // is waiting at or has requested, so its prior is a coin flip; BusGenius almost always stops.
    export const DEFAULT_STOP_RATE: Record<Lessy.Source, number> = { busgenius: 0.9, mountain_line: 0.5 };
    export const DEFAULT_DWELL_MINUTES: Record<Lessy.Source, number> = { busgenius: 0.75, mountain_line: 0.4 };
    export const MAX_DWELL_MINUTES = 10;
    export const STATIONARY_MPH = 2;
    export const STATIONARY_M = 8;
    // A stop crossed between two reports this close together without being seen there was skipped.
    export const MAX_PASS_GAP_S = 25;
    export const MAX_LEG_M = 1500;
    export const MAX_SPEED_MPH = 60;
    export const MIN_SEGMENT_MINUTES = 1;
    // Dwells are heavy-tailed (timepoint holds, layovers), so a parked bus's remaining dwell comes from the
    // stop's dwell histogram rather than the mean.
    export const DWELL_BIN_S = 10;
    export const MIN_HISTOGRAM_DWELLS = 5;
    // Whether a Mountain Line bus stops depends on who's waiting (more the longer since the last bus) and who's
    // aboard to request it, so stop rates are also learned per gap since the previous bus and per load.
    export const GAP_BIN_MINUTES = [2, 5, 10, 20];
    export const BUSY_LOAD_RATIO = 0.25;
    // Today's pace (snow, traffic, events) vs history: recent travel time over what history expected for the
    // same stretches, remembered for about PACE_MEMORY_MINUTES and shrunk toward 1 by PACE_PRIOR_MINUTES.
    export const PACE_MEMORY_MINUTES = 20;
    export const PACE_PRIOR_MINUTES = 5;
    export const PACE_LIMITS = [0.6, 1.6] as const;
    // A stretch's usual speed must be well established, or noise in it reads as buses running fast.
    export const PACE_MIN_HISTORY_MINUTES = 30;
    // An early bus waits at a timepoint for its scheduled departure; further early than this and it's more likely
    // the previous trip running late.
    export const MAX_TIMEPOINT_HOLD_MINUTES = 5;
    // Whether a bus at a timepoint holds depends on whether it's early for its own trip, which the feed doesn't say.
    // So timepoints learn dwell histograms per whole minute between arriving and the next scheduled departure (any
    // trip's): an on-time bus waits it out, a late one arriving just before the next trip's slot doesn't.
    export const HOLD_GAP_MAX_MINUTES = 10;
    // Buses pull away from a stop slowly, speed up, and slow again for lights and turns. Each
    // PROFILE_BIN_M of its route learns how slow it usually is there, which shapes where a bus is within a leg
    // (the leg's travel time still comes from segment_speeds). PROFILE_PRIOR_M of average speed smooths thin bins.
    export const PROFILE_BIN_M = 40;
    export const PROFILE_PRIOR_M = 120;
    // Riders leave in proportion to who's aboard (half the bus empties at the NAU Bookstore) and board in numbers
    // that depend on the stop, so a bus's load is carried stop by stop as load × (1 - share off) + riders on.
    export const DEFAULT_ALIGHT_SHARE = 0.1;
    export const BUSGENIUS_TERMINAL_STOP_IDS = ['1525'];
    export const PRIOR_WEIGHT = 3;
    // Logging off: a bus that stops reporting for LOGOFF_MIN_GONE_MINUTES within LOGOFF_WINDOW_MINUTES of leaving a
    // stop ended its shift (or went on break) there; shorter gaps are GPS dropouts. Each stop visit is a chance to log
    // off, learned per stop, time on duty and hour of day. BusGenius drivers break at San Francisco every 2-3 hours;
    // Mountain Line buses finish a lap at the Downtown Connection Center and drive off-route to the yard.
    export const LOGOFF_MIN_GONE_MINUTES = 5;
    export const LOGOFF_WINDOW_MINUTES = 20;
    export const TERMINAL_LOGOFF_PRIOR = 0.1;
    export const STOP_LOGOFF_PRIOR = 0.005;
    export const LOGOFF_PRIOR_WEIGHT = 5;
    export const ON_DUTY_BIN_HOURS = [1, 1.5, 2, 2.5, 3, 4, 6, 8, 10];
    // Each bus also runs a block that ends at much the same time every day (BusGenius 86 breaks at about 9:45, 12:45
    // and 16:50), so its own logoffs on other days count, weighted by how close in time of day they were.
    export const BUS_LOGOFF_SLOT_MINUTES = 5;
    export const BUS_LOGOFF_SIGMA_MINUTES = 8;
    // A bus is drawn until it has more likely than not logged off.
    export const DISAPPEAR_THRESHOLD = 0.5;
    // A bus already past its usual drive to the yard is about to drop off.
    export const MIN_GARAGE_REMAINING_MINUTES = 1;
    export const MAX_LAPS = 2;
    export const ARRIVAL_HORIZON_MINUTES = 2 * NEAR_TERM_MINUTES;
    export const STALE_REPORT_MINUTES = 2;
    // Slow zones: stretches of PROFILE_BIN_M bins where buses usually run under SLOW_ZONE_RATIO of the route's typical
    // speed (lights, turns, crossings, the crawl into and out of a stop), costing at least MIN_SLOW_ZONE_DELAY_S.
    export const SLOW_ZONE_RATIO = 0.6;
    export const MIN_SLOW_ZONE_DELAY_S = 6;
    export const MIN_PROFILE_MINUTES = 3;
    // Timeline tracks are sampled this often and thinned to the keyframes a client needs to redraw them within
    // TRACK_TOLERANCE_M by interpolating linearly.
    export const TRACK_STEP_S = 5;
    export const TRACK_TOLERANCE_M = 2;

    const MINUTE_MS = 60_000;
    const DAY_MS = 86_400_000;
    const SLOTS_PER_DAY = 24 * 60 / SLOT_MINUTES;

    export interface Snapshot {
        timestamp: Date;
        buses: Lessy.Bus[];
    };

    export interface SnapshotStore {
        append(snapshot: Snapshot): PromiseResult<ResponseSuccess>;
        range(from: Date, to: Date): PromiseResult<Snapshot[]>;
    };

    export class MemorySnapshotStore implements SnapshotStore {
        private snapshots: Snapshot[] = [];
        async append(snapshot: Snapshot): PromiseResult<ResponseSuccess> {
            this.snapshots.push(snapshot);
            return { success: true };
        }
        async range(from: Date, to: Date): PromiseResult<Snapshot[]> {
            return this.snapshots.filter(snapshot => snapshot.timestamp >= from && snapshot.timestamp <= to);
        }
    };

    export interface SlowZone {
        source: Lessy.Source;
        route_id: string;
        from_m: number;
        to_m: number;
        speed_mph: number; // usual speed through the zone
        typical_mph: number; // the route's usual speed elsewhere
        delay_s: number; // time lost vs the typical speed, per pass
        stop_key?: string; // a stop in or next to the zone, which explains at least some of it
    };

    export interface TrackEvent {
        stop_key: string;
        arrive_s: number;
        depart_s: number;
        logoff_probability: number; // of logging off here, if it gets here
        gone_probability: number; // of having logged off here or earlier
    };

    // [offset_s, metres along route_id's route (counting on past its end on a loop) or null off it, lat, lon, heading_deg, passengers]
    export type TrackPoint = [number, number | null, number, number, number, number];

    export interface Track {
        id: string;
        source: Lessy.Source;
        route_id?: string;
        capacity: number;
        points: TrackPoint[]; // keyframes: interpolate linearly between them
        events: TrackEvent[]; // stops it's predicted to reach within the horizon
        gone_s?: number; // when it drops off the feed (logged off)
    };

    export interface Arrival {
        bus_id: string;
        source: Lessy.Source;
        route_id?: string;
        minutes: number;
        passenger_count: number;
        capacity: number;
    };

    export type PredictedStop = Lessy.Stop & {
        predicted_waiting: number | null;
        minutes_until_bus: number | null;
        upcoming: Arrival[];
    };

    interface Sample {
        sum: number;
        count: number;
    };
    type Samples = Map<string, Sample>;

    interface Layout {
        day: number;
        slot: number;
        day_type: 'weekday' | 'weekend';
        snapshots: { minutes: number; buses: Lessy.Bus[] }[];
    };

    export interface Model {
        boardings: Samples; // riders gained per bus visit (0 when it drove past)
        alightings: Samples; // share of the riders aboard who got off, per bus visit
        headways: Samples;
        dwells: Samples; // minutes, only for visits where the bus actually stopped
        stop_rates: Samples; // 1 stopped / 0 passed through, per visit
        segment_speeds: Samples; // metres (sum) over minutes (count) on the leg into a stop, dwell excluded
        motion: Map<string, Motion>; // bus key -> what its latest reports showed
        dwell_histograms: Map<string, number[]>; // stop key -> count of stopped dwells per DWELL_BIN_S bin
        hold_histograms: Map<string, number[]>; // timepoint stop key|g<minutes to next departure> -> dwells (0 if it passed)
        last_departure: Map<string, number>; // stop key -> when a bus last left or passed it
        logoffs: Samples; // per stop visit: 1 logged off after it, 0 carried on
        garages: Map<Lessy.Source, Garage>; // where buses that leave the route to log off end up
        pace: Record<Lessy.Source, number>; // > 1: buses are running slower than usual right now
        profile: Samples; // route key#bin -> metres (sum) over minutes (count) through that bin, dwell excluded
        terminal_priors: Set<string>;
        speed_mph: Record<Lessy.Source, number>;
        layouts: Map<string, Layout>;
        occupancy: Samples;
    };

    export interface Context {
        model: Model;
        network: Lessy.Network;
        live?: Lessy.Live;
        now?: Date;
    };

    interface StopEvent {
        stop_key: string;
        travelled_m: number;
        arrive_min: number;
        depart_min: number;
        logoff_probability: number; // of logging off here, if it gets here
        gone_probability: number; // of having logged off here or earlier
        disappears: boolean; // more likely than not gone after this stop
        current: boolean;
        meters_per_min: number; // on the leg into this stop
    };

    interface Journey {
        route: Lessy.Route;
        start_m: number;
        meters_per_min: number; // on the leg in progress when the journey ends
        events: StopEvent[];
    };

    export interface Motion {
        stationary: boolean;
        stopped_since?: number; // when it stopped at the stop it's sitting at now
        on_since: number; // when it came on duty
        left_route_at?: number; // left its route after serving it (heading to the yard)
    };

    export interface Garage {
        lat: number;
        lon: number;
        minutes: number; // usual drive from leaving the route to logging off
    };

    interface Visit {
        stop_key: string;
        arrived: number;
        count_before: number;
        load: number; // load_bin on arrival
        stopped_from?: number;
        stopped_until?: number;
    };

    interface BusState {
        lat: number;
        lon: number;
        passenger_count: number;
        time: number;
        last_updated: number;
        route?: Lessy.Route;
        path_m?: number;
        stop_key?: string;
        stationary: boolean;
        visit?: Visit;
        bus_key: string;
        on_since: number;
        served: boolean; // has been on its route this shift
        left_route_at?: number;
        decision?: { stop_key: string; time: number }; // the last stop it could have logged off after
    };

    function slot_of(date: Date) {
        const { day, weekday, minutes } = Lessy.arizona_time(date);
        return {
            day,
            weekday,
            minutes,
            slot: Math.floor(minutes / SLOT_MINUTES),
            day_type: (weekday === 0 || weekday === 6 ? 'weekend' : 'weekday') as Layout['day_type']
        };
    }

    function add_sample(samples: Samples, key: string, value: number, weight = 1) {
        const sample = samples.get(key) ?? { sum: 0, count: 0 };
        sample.sum += value;
        sample.count += weight;
        samples.set(key, sample);
    }

    // Also files the sample under the bare id, the last fallback when no time bucket has data.
    function add_bucketed(samples: Samples, id: string, date: Date, value: number, weight = 1) {
        const { weekday, slot, day_type } = slot_of(date);
        add_sample(samples, `${id}|d${weekday}|${slot}`, value, weight);
        add_sample(samples, `${id}|${day_type}|${slot}`, value, weight);
        add_sample(samples, id, value, weight);
    }

    // any_time also falls back to every sample for the id, regardless of when it was taken.
    function lookup_sample(samples: Samples, id: string, date: Date, any_time = false): Sample | null {
        const { weekday, slot, day_type } = slot_of(date);
        const previous_slot = (slot + SLOTS_PER_DAY - 1) % SLOTS_PER_DAY;
        const next_slot = (slot + 1) % SLOTS_PER_DAY;
        const tiers = [
            [`${id}|d${weekday}|${slot}`],
            [`${id}|d${weekday}|${previous_slot}`, `${id}|d${weekday}|${next_slot}`],
            [`${id}|${day_type}|${slot}`],
            ...(any_time ? [[id]] : [])
        ];
        for (const tier of tiers) {
            let sum = 0, count = 0;
            for (const key of tier) {
                const sample = samples.get(key);
                if (sample === undefined) continue;
                sum += sample.sum;
                count += sample.count;
            }
            if (count > 0) return { sum, count };
        }
        return null;
    }

    function lookup(samples: Samples, id: string, date: Date): number | null {
        const sample = lookup_sample(samples, id, date);
        return sample !== null ? sample.sum / sample.count : null;
    }

    function nearest_stop(bus: Lessy.Bus, stops: Lessy.Stop[]) {
        let nearest: Lessy.Stop | undefined;
        let nearest_m = STOP_RADIUS_M;
        for (const stop of stops) {
            if (stop.source !== bus.source) continue;
            const meters = distance_m(bus, stop);
            if (meters > nearest_m) continue;
            nearest = stop;
            nearest_m = meters;
        }
        return nearest;
    }

    // Matching by distance along the bus's own route keeps it off the stop across the street (NB vs SB).
    function route_stop_at(route: Lessy.Route, path_m: number) {
        let nearest: string | undefined;
        let nearest_m = STOP_RADIUS_M;
        for (const [stop_key, stop_m] of Object.entries(route.stop_distances_m)) {
            let meters = Math.abs(stop_m - path_m);
            if (route.loop) meters = Math.min(meters, route.length_m - meters);
            if (meters > nearest_m) continue;
            nearest = stop_key;
            nearest_m = meters;
        }
        return nearest;
    }

    function next_stop_key(route: Lessy.Route, path_m: number) {
        let next: string | undefined;
        let next_m = Infinity;
        for (const [stop_key, stop_m] of Object.entries(route.stop_distances_m)) {
            const ahead = RoutePath.distance_ahead(route, path_m, stop_m);
            if (ahead === undefined || ahead <= 0 || ahead >= next_m) continue;
            next = stop_key;
            next_m = ahead;
        }
        return next;
    }

    function gap_bin(gap_minutes: number) {
        return GAP_BIN_MINUTES.filter(threshold => gap_minutes >= threshold).length;
    }

    // 0 empty, 1 a few riders aboard, 2 busy.
    function load_bin(passenger_count: number, capacity: number) {
        if (passenger_count < 1) return 0;
        return passenger_count < BUSY_LOAD_RATIO * capacity ? 1 : 2;
    }

    // Calls visit(bin, metres in that bin) for the stretch of route starting at from_m.
    // The cursor snaps to each bin's end rather than adding lengths: a few ulps short of an edge, position += length
    // can round back to the same value and never get past it.
    function each_bin(route: Lessy.Route, from_m: number, meters: number, visit: (bin: number, length: number) => void) {
        if (!Number.isFinite(from_m) || !Number.isFinite(meters)) return;
        let at = route.loop ? ((from_m % route.length_m) + route.length_m) % route.length_m : from_m;
        let remaining = meters;
        while (remaining > 1e-6) {
            if (at >= route.length_m) {
                if (!route.loop) return;
                at = 0;
            }
            const bin = Math.floor(at / PROFILE_BIN_M);
            const end = Math.min((bin + 1) * PROFILE_BIN_M, route.length_m);
            if (remaining < end - at) {
                visit(bin, remaining);
                return;
            }
            visit(bin, end - at);
            remaining -= end - at;
            at = end;
        }
    }

    function on_duty_bin(minutes: number) {
        return ON_DUTY_BIN_HOURS.filter(hours => minutes >= hours * 60).length;
    }

    function logoff_keys(stop_key: string, date: Date, on_duty_minutes: number) {
        const { weekday, minutes } = Lessy.arizona_time(date);
        const day_type = weekday === 0 || weekday === 6 ? 'weekend' : 'weekday';
        return { stop: stop_key, duty: `${stop_key}|a${on_duty_bin(on_duty_minutes)}`, hour: `${stop_key}|${day_type}|h${Math.floor(minutes / 60)}` };
    }

    function bus_logoff_key(bus_key: string, stop_key: string, date: Date, slot_offset = 0) {
        const { weekday, minutes } = Lessy.arizona_time(date);
        const slots = 24 * 60 / BUS_LOGOFF_SLOT_MINUTES;
        const slot = (Math.floor(minutes / BUS_LOGOFF_SLOT_MINUTES) + slot_offset + slots) % slots;
        return `${bus_key}|${stop_key}|${weekday === 0 || weekday === 6 ? 'weekend' : 'weekday'}|s${slot}`;
    }

    // This bus's visits to the stop at about this time of day on other days, Gaussian-weighted by how far apart.
    function bus_logoff_sample(model: Model, bus_key: string, stop_key: string, date: Date): Sample {
        let sum = 0, count = 0;
        const reach = Math.ceil(2 * BUS_LOGOFF_SIGMA_MINUTES / BUS_LOGOFF_SLOT_MINUTES);
        for (let offset = -reach; offset <= reach; offset++) {
            const sample = model.logoffs.get(bus_logoff_key(bus_key, stop_key, date, offset));
            if (sample === undefined) continue;
            const weight = Math.exp(-0.5 * (offset * BUS_LOGOFF_SLOT_MINUTES / BUS_LOGOFF_SIGMA_MINUTES) ** 2);
            sum += sample.sum * weight;
            count += sample.count * weight;
        }
        return { sum, count };
    }

    // Minutes from `at` to the next scheduled departure from a timepoint; undefined if stop_key isn't one.
    function schedule_gap(timepoints: Record<string, number[]> | undefined, stop_key: string, at: number) {
        const times = timepoints?.[stop_key];
        if (times === undefined || times.length === 0) return undefined;
        const next = times.find(time => time >= at);
        return next !== undefined ? (next - at) / MINUTE_MS : HOLD_GAP_MAX_MINUTES;
    }

    function hold_key(stop_key: string, gap_minutes: number) {
        return `${stop_key}|g${Math.min(HOLD_GAP_MAX_MINUTES, Math.floor(gap_minutes))}`;
    }

    function segment_key(route: Lessy.Route, stop_key: string) {
        return `${Lessy.key(route)}>${stop_key}`;
    }

    function terminal_priors({ routes }: Lessy.Network) {
        const priors = new Set(BUSGENIUS_TERMINAL_STOP_IDS.map(id => Lessy.key({ id, source: 'busgenius' })));
        for (const route of routes) {
            if (route.source !== 'mountain_line') continue;
            const first = Object.entries(route.stop_distances_m).sort((a, b) => a[1] - b[1])[0];
            if (first !== undefined) priors.add(first[0]);
        }
        return priors;
    }

    // Incremental model: feed snapshots in chronological order with add(), read the current model with model().
    export class ModelBuilder {
        private readonly boardings: Samples = new Map();
        private readonly alightings: Samples = new Map();
        private readonly headways: Samples = new Map();
        private readonly dwells: Samples = new Map();
        private readonly dwell_histograms = new Map<string, number[]>();
        private readonly hold_histograms = new Map<string, number[]>();
        private readonly stop_rates: Samples = new Map();
        private readonly segment_speeds: Samples = new Map();
        private readonly profile: Samples = new Map();
        private readonly logoffs: Samples = new Map();
        private readonly garage_samples = new Map<Lessy.Source, { lat: number; lon: number; minutes: number; count: number }>();
        private readonly gone = new Map<string, { state: BusState; source: Lessy.Source }>(); // stopped reporting recently
        private readonly speeds: Samples = new Map();
        private readonly occupancy: Samples = new Map();
        private readonly layouts = new Map<string, Layout>();
        private readonly states = new Map<string, BusState>();
        private readonly last_departure = new Map<string, number>();
        private readonly terminal_priors: Set<string>;
        private readonly pace: Record<Lessy.Source, { actual: number; expected: number; time: number }> = {
            busgenius: { actual: 0, expected: 0, time: 0 },
            mountain_line: { actual: 0, expected: 0, time: 0 }
        };
        private previous_time: number | undefined;

        constructor(private readonly network: Lessy.Network) {
            this.terminal_priors = terminal_priors(network);
        }

        // Snapshots must arrive in order; a repeat of the previous timestamp (e.g. two collectors) is dropped.
        add(snapshot: Snapshot) {
            const { stops, routes } = this.network;
            const { segment_speeds, speeds, states } = this;
            const time = snapshot.timestamp.getTime();
            if (this.previous_time !== undefined && time <= this.previous_time) return;
            const previous_time = this.previous_time;
            // Gone long enough to have logged off rather than dropped out. A collection gap (overnight) says nothing.
            const contiguous = previous_time !== undefined && time - previous_time <= MAX_SNAPSHOT_GAP_MINUTES * MINUTE_MS;
            for (const [bus_key, { state, source }] of this.gone) {
                if (time - state.time <= LOGOFF_MIN_GONE_MINUTES * MINUTE_MS) continue;
                if (contiguous) this.record_logoff(state, source);
                this.gone.delete(bus_key);
            }
            const present = new Set<string>();
            for (const bus of snapshot.buses) {
                const bus_key = Lessy.key(bus);
                present.add(bus_key);
                const last_updated = bus.last_updated.getTime();
                if (time - last_updated > STALE_REPORT_MINUTES * MINUTE_MS) {
                    const stale = states.get(bus_key);
                    if (stale !== undefined) this.end_session(bus_key, bus.source, stale);
                    states.delete(bus_key);
                    continue;
                }
                const previous = states.get(bus_key) ?? this.revive(bus_key);
                // No new report since last time: nothing new was observed.
                if (previous !== undefined && last_updated === previous.last_updated) continue;

                const route = RoutePath.find_route(routes, bus);
                const path_m = route && RoutePath.position(bus, route);
                const nearest = route === undefined || path_m === undefined ? nearest_stop(bus, stops) : undefined;
                const stop_key = route !== undefined && path_m !== undefined ? route_stop_at(route, path_m) : nearest && Lessy.key(nearest);
                const fresh = previous !== undefined && time - previous.time <= MAX_SNAPSHOT_GAP_MINUTES * MINUTE_MS;
                const moved_m = fresh ? travelled_m(previous, { route, path_m }) : undefined;
                const stationary = bus.speed_mph !== undefined
                    ? bus.speed_mph < STATIONARY_MPH
                    : fresh && (moved_m ?? distance_m(previous, bus)) < STATIONARY_M;
                const state: BusState = { lat: bus.lat, lon: bus.lon, passenger_count: bus.passenger_count, time, last_updated, route, path_m, stop_key, stationary, bus_key, on_since: time, served: path_m !== undefined };

                if (!fresh) {
                    if (previous !== undefined) this.close_visit(previous, previous.time);
                } else {
                    state.on_since = previous.on_since;
                    state.served ||= previous.served;
                    if (path_m === undefined && previous.served) state.left_route_at = previous.left_route_at ?? time;
                    const midpoint = (previous.time + time) / 2;
                    const minutes = (time - previous.time) / MINUTE_MS;
                    // Dwells start and end at interval midpoints, so each end parked at a stop gives half the
                    // interval to dwell; only the rest is travel time.
                    const was_parked = previous.visit?.stopped_until === previous.time;
                    const now_parked = stationary && stop_key !== undefined;
                    const travel_minutes = minutes * (1 - (was_parked ? 0.5 : 0) - (now_parked ? 0.5 : 0));
                    const meters = moved_m ?? (route === undefined ? distance_m(previous, bus) : undefined);
                    if (meters !== undefined && travel_minutes > 0 && meters <= MAX_LEG_M && meters / travel_minutes < MAX_SPEED_MPH * METERS_PER_MILE / 60) {
                        const into = moved_m !== undefined ? next_stop_key(route!, previous.path_m!) : undefined;
                        if (into !== undefined) {
                            const segment = segment_key(route!, into);
                            const usual = lookup_sample(segment_speeds, segment, snapshot.timestamp, true);
                            if (usual !== null && usual.count >= PACE_MIN_HISTORY_MINUTES && usual.sum > 0) this.add_pace(bus.source, time, travel_minutes, meters / (usual.sum / usual.count));
                            add_bucketed(segment_speeds, segment, snapshot.timestamp, meters, travel_minutes);
                        }
                        add_sample(speeds, bus.source, meters, travel_minutes);
                        if (moved_m !== undefined) this.add_profile(route!, previous.path_m!, moved_m, travel_minutes);
                    }

                    // Stops crossed between reports without ever being seen inside their radius.
                    if (moved_m !== undefined && moved_m > 0 && moved_m <= MAX_LEG_M && time - previous.time <= MAX_PASS_GAP_S * 1000) {
                        for (const passed of RoutePath.stops_passed(route!, previous.path_m!, moved_m)) {
                            if (passed === previous.visit?.stop_key || passed === stop_key) continue;
                            this.resolve_decision(previous, 0);
                            this.record_hold(passed, time, 0);
                            this.record_departure(passed, snapshot.timestamp, load_bin(previous.passenger_count, bus.capacity), false, 0, 0, previous.passenger_count >= 1 ? 0 : undefined);
                        }
                    }

                    if (previous.visit !== undefined && previous.visit.stop_key !== stop_key) this.close_visit(previous, midpoint, bus.passenger_count);
                    if (stop_key !== undefined) {
                        const visit: Visit = previous.visit?.stop_key === stop_key ? previous.visit : { stop_key, arrived: time, count_before: previous.passenger_count, load: load_bin(previous.passenger_count, bus.capacity) };
                        if (stationary) {
                            visit.stopped_from ??= midpoint;
                            visit.stopped_until = time;
                        }
                        state.visit = visit;
                    }
                    state.decision = previous.decision;
                }
                states.set(bus_key, state);
            }

            if (contiguous) {
                for (const [bus_key, state] of states) {
                    if (present.has(bus_key)) continue;
                    const [source] = bus_key.split(':') as [Lessy.Source];
                    this.end_session(bus_key, source, state);
                    states.delete(bus_key);
                }
            }
            this.add_layout(snapshot);
            this.previous_time = time;
        }

        // Spreads an interval's travel over the bins it covered; a bus that didn't move (a red light) adds its
        // time to the bin it waited in.
        private add_profile(route: Lessy.Route, from_m: number, meters: number, minutes: number) {
            const key = (bin: number) => `${Lessy.key(route)}#${bin}`;
            if (meters <= 0) {
                each_bin(route, from_m, 1, bin => add_sample(this.profile, key(bin), 0, minutes));
                return;
            }
            each_bin(route, from_m, meters, (bin, length) => add_sample(this.profile, key(bin), length, minutes * length / meters));
        }

        private add_pace(source: Lessy.Source, time: number, actual_minutes: number, expected_minutes: number) {
            const pace = this.pace[source];
            const decay = Math.exp(-Math.max(0, time - pace.time) / (PACE_MEMORY_MINUTES * MINUTE_MS));
            pace.actual = pace.actual * decay + actual_minutes;
            pace.expected = pace.expected * decay + expected_minutes;
            pace.time = time;
        }

        private pace_of(source: Lessy.Source) {
            const pace = this.pace[source];
            const decay = this.previous_time !== undefined ? Math.exp(-Math.max(0, this.previous_time - pace.time) / (PACE_MEMORY_MINUTES * MINUTE_MS)) : 0;
            const ratio = (pace.actual * decay + PACE_PRIOR_MINUTES) / (pace.expected * decay + PACE_PRIOR_MINUTES);
            return Math.min(PACE_LIMITS[1], Math.max(PACE_LIMITS[0], ratio));
        }

        // The bus stopped reporting. Whether it logged off is only known once it has stayed gone a while.
        private end_session(bus_key: string, source: Lessy.Source, state: BusState) {
            this.close_visit(state, state.time);
            this.gone.set(bus_key, { state, source });
        }

        // Back after a dropout too short to be a logoff: carry on where it left off.
        private revive(bus_key: string) {
            const entry = this.gone.get(bus_key);
            this.gone.delete(bus_key);
            return entry?.state;
        }

        private resolve_decision(state: BusState, logged_off: 0 | 1) {
            const decision = state.decision;
            if (decision === undefined) return;
            state.decision = undefined;
            const keys = logoff_keys(decision.stop_key, new Date(decision.time), (decision.time - state.on_since) / MINUTE_MS);
            for (const key of Object.values(keys)) add_sample(this.logoffs, key, logged_off);
            add_sample(this.logoffs, bus_logoff_key(state.bus_key, decision.stop_key, new Date(decision.time)), logged_off);
        }

        private record_logoff(state: BusState, source: Lessy.Source) {
            if (state.decision === undefined || state.time - state.decision.time > LOGOFF_WINDOW_MINUTES * MINUTE_MS) return;
            if (state.path_m === undefined && state.left_route_at !== undefined) {
                const garage = this.garage_samples.get(source) ?? { lat: 0, lon: 0, minutes: 0, count: 0 };
                garage.lat += state.lat;
                garage.lon += state.lon;
                garage.minutes += (state.time - state.left_route_at) / MINUTE_MS;
                garage.count++;
                this.garage_samples.set(source, garage);
            }
            this.resolve_decision(state, 1);
        }

        // The bus has left state.visit's stop (at time `left`); passenger_count is its load afterwards.
        private close_visit(state: BusState, left: number, passenger_count = state.passenger_count) {
            const visit = state.visit;
            if (visit === undefined) return;
            state.visit = undefined;
            this.resolve_decision(state, 0);
            state.decision = { stop_key: visit.stop_key, time: left };
            const date = new Date(left);
            const stopped = visit.stopped_from !== undefined;
            const dwell = stopped ? (Math.min(left, visit.stopped_until! + (left - state.time)) - visit.stopped_from!) / MINUTE_MS : 0;
            this.record_hold(visit.stop_key, visit.stopped_from ?? visit.arrived, dwell);
            const change = passenger_count - visit.count_before;
            const alighted = visit.count_before >= 1 ? Math.max(0, -change) / visit.count_before : undefined;
            this.record_departure(visit.stop_key, date, visit.load, stopped, dwell, Math.max(0, change), alighted);
        }

        private record_hold(stop_key: string, arrived: number, dwell_minutes: number) {
            const gap = schedule_gap(Timetable.loaded_timepoints(new Date(arrived)), stop_key, arrived);
            if (gap === undefined || dwell_minutes > MAX_DWELL_MINUTES) return;
            const key = hold_key(stop_key, gap);
            const histogram = this.hold_histograms.get(key) ?? new Array<number>(MAX_DWELL_MINUTES * 60 / DWELL_BIN_S + 1).fill(0);
            histogram[Math.floor(Math.max(0, dwell_minutes) * 60 / DWELL_BIN_S)]++;
            this.hold_histograms.set(key, histogram);
        }

        // alighted is the share of riders aboard who got off; undefined when the bus arrived empty.
        private record_departure(stop_key: string, date: Date, load: number, stopped: boolean, dwell_minutes: number, boarded: number, alighted: number | undefined) {
            const time = date.getTime();
            const last = this.last_departure.get(stop_key);
            add_bucketed(this.stop_rates, stop_key, date, stopped ? 1 : 0);
            if (last !== undefined) {
                const gap = gap_bin((time - last) / MINUTE_MS);
                add_sample(this.stop_rates, `${stop_key}|g${gap}`, stopped ? 1 : 0);
                add_sample(this.stop_rates, `${stop_key}|g${gap}|l${load}`, stopped ? 1 : 0);
            }
            if (stopped && dwell_minutes <= MAX_DWELL_MINUTES) {
                add_bucketed(this.dwells, stop_key, date, Math.max(0, dwell_minutes));
                const histogram = this.dwell_histograms.get(stop_key) ?? new Array<number>(MAX_DWELL_MINUTES * 60 / DWELL_BIN_S + 1).fill(0);
                histogram[Math.floor(Math.max(0, dwell_minutes) * 60 / DWELL_BIN_S)]++;
                this.dwell_histograms.set(stop_key, histogram);
            }
            add_bucketed(this.boardings, stop_key, date, boarded);
            if (alighted !== undefined) add_bucketed(this.alightings, stop_key, date, alighted);
            if (last !== undefined && time - last <= MAX_HEADWAY_MINUTES * MINUTE_MS) {
                add_bucketed(this.headways, stop_key, date, (time - last) / MINUTE_MS);
            }
            this.last_departure.set(stop_key, time);
        }

        private add_layout(snapshot: Snapshot) {
            const { day, weekday, minutes, slot, day_type } = slot_of(snapshot.timestamp);
            const layout_key = `d${weekday}|${slot}`;
            const layout = this.layouts.get(layout_key);
            const entry = { minutes, buses: snapshot.buses };
            if (layout === undefined || day > layout.day) this.layouts.set(layout_key, { day, slot, day_type, snapshots: [entry] });
            else if (day === layout.day) layout.snapshots.push(entry);
            for (const bus of snapshot.buses) {
                if (bus.capacity <= 0) continue;
                add_sample(this.occupancy, `${bus.source}|d${weekday}|${slot}`, bus.passenger_count / bus.capacity);
                add_sample(this.occupancy, `${bus.source}|${day_type}|${slot}`, bus.passenger_count / bus.capacity);
            }
        }

        model(): Model {
            const speed_of_source = (source: Lessy.Source) => {
                const sample = this.speeds.get(source);
                return sample !== undefined && sample.count > 0 ? sample.sum / sample.count * 60 / METERS_PER_MILE : DEFAULT_SPEED_MPH;
            };
            const motion = new Map<string, Motion>();
            for (const [bus_key, state] of this.states) {
                const stopped = state.visit?.stopped_from !== undefined && state.visit.stopped_until === state.time;
                motion.set(bus_key, { stationary: state.stationary, stopped_since: stopped ? state.visit!.stopped_from : undefined, on_since: state.on_since, left_route_at: state.left_route_at });
            }
            const garages = new Map<Lessy.Source, Garage>();
            for (const [source, garage] of this.garage_samples) {
                garages.set(source, { lat: garage.lat / garage.count, lon: garage.lon / garage.count, minutes: garage.minutes / garage.count });
            }
            return {
                motion,
                dwell_histograms: this.dwell_histograms,
                hold_histograms: this.hold_histograms,
                last_departure: this.last_departure,
                profile: this.profile,
                pace: { busgenius: this.pace_of('busgenius'), mountain_line: this.pace_of('mountain_line') },
                boardings: this.boardings,
                alightings: this.alightings,
                headways: this.headways,
                dwells: this.dwells,
                stop_rates: this.stop_rates,
                segment_speeds: this.segment_speeds,
                logoffs: this.logoffs,
                garages,
                terminal_priors: this.terminal_priors,
                speed_mph: {
                    busgenius: speed_of_source('busgenius'),
                    mountain_line: speed_of_source('mountain_line')
                },
                layouts: this.layouts,
                occupancy: this.occupancy
            };
        }
    };

    export function build_model(snapshots: Snapshot[], network: Lessy.Network): Model {
        const builder = new ModelBuilder(network);
        const sorted = [...snapshots].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
        for (const snapshot of sorted) builder.add(snapshot);
        return builder.model();
    }

    // How long the bus stays once it has stopped.
    function stopped_dwell_minutes(model: Model, stop_key: string, source: Lessy.Source, timestamp: Date) {
        const sample = lookup_sample(model.dwells, stop_key, timestamp, true);
        const prior = DEFAULT_DWELL_MINUTES[source];
        return ((sample?.sum ?? 0) + prior * PRIOR_WEIGHT) / ((sample?.count ?? 0) + PRIOR_WEIGHT);
    }

    function shrink(sample: Sample | null | undefined, prior: number) {
        return ((sample?.sum ?? 0) + prior * PRIOR_WEIGHT) / ((sample?.count ?? 0) + PRIOR_WEIGHT);
    }

    export interface Demand {
        gap_minutes?: number; // since the previous bus left the stop
        passenger_count: number;
        capacity: number;
    };

    // A bus stops if someone is waiting or someone aboard asks. Riders turn up at rate λ = boardings per bus /
    // minutes between buses, so P(waiting) = 1 - e^(-λ·gap); whatever the stop's usual rate isn't explained by
    // waiting riders at the usual headway is put down to requests from aboard.
    function waiting_prior(model: Model, stop_key: string, timestamp: Date, base: number, gap_minutes: number) {
        const boardings = lookup(model.boardings, stop_key, timestamp);
        const headway = lookup(model.headways, stop_key, timestamp);
        if (boardings === null || headway === null || headway <= 0) return base;
        const usual_waiting = 1 - Math.exp(-boardings);
        if (usual_waiting >= 1) return base;
        const requested = Math.min(1, Math.max(0, (base - usual_waiting) / (1 - usual_waiting)));
        return 1 - Math.exp(-boardings * gap_minutes / headway) * (1 - requested);
    }

    // Each level (stop and time of day, then gap since the last bus, then load) is shrunk toward the one before
    // it, so sparse conditions fall back smoothly.
    function stop_rate(model: Model, stop_key: string, source: Lessy.Source, timestamp: Date, demand?: Demand) {
        const base = shrink(lookup_sample(model.stop_rates, stop_key, timestamp, true), DEFAULT_STOP_RATE[source]);
        if (demand?.gap_minutes === undefined) return base;
        const gap = gap_bin(demand.gap_minutes);
        const by_gap = shrink(model.stop_rates.get(`${stop_key}|g${gap}`), waiting_prior(model, stop_key, timestamp, base, demand.gap_minutes));
        return shrink(model.stop_rates.get(`${stop_key}|g${gap}|l${load_bin(demand.passenger_count, demand.capacity)}`), by_gap);
    }

    // Expected time lost at a stop the bus hasn't reached yet: it may well drive straight past.
    function expected_dwell_minutes(model: Model, stop_key: string, source: Lessy.Source, timestamp: Date, demand?: Demand) {
        return stop_rate(model, stop_key, source, timestamp, demand) * stopped_dwell_minutes(model, stop_key, source, timestamp);
    }

    // Dwell left at the stop the bus is at now. Still moving: it may yet stop if the stop is ahead, and has
    // left it if it's behind. Sitting there: E[D - waited | D > waited] from the stop's dwells, with waited
    // unknown meaning we caught it at a random moment of its dwell (E[D²] / 2E[D]).
    // hold: the timepoint's dwells for when this bus got there, which replace the stop's usual ones.
    function remaining_dwell_minutes(bus: Lessy.Bus, stop_key: string, approaching: boolean, model: Model, timestamp: Date, demand: Demand, hold?: number[]) {
        const motion = model.motion.get(Lessy.key(bus));
        const moving = bus.speed_mph !== undefined ? bus.speed_mph >= STATIONARY_MPH : motion !== undefined && !motion.stationary;
        if (moving && hold !== undefined) return approaching ? histogram_mean(hold) : 0;
        if (moving) return approaching ? expected_dwell_minutes(model, stop_key, bus.source, timestamp, demand) : 0;
        const since = motion?.stopped_since;
        const waited = since !== undefined ? Math.max(0, (bus.last_updated.getTime() - since) / MINUTE_MS) : undefined;
        const histogram = hold ?? model.dwell_histograms.get(stop_key);
        const total = histogram?.reduce((sum, count) => sum + count, 0) ?? 0;
        if (histogram === undefined || total < MIN_HISTOGRAM_DWELLS) {
            const dwell = stopped_dwell_minutes(model, stop_key, bus.source, timestamp);
            return waited === undefined ? dwell / 2 : Math.max(dwell - waited, dwell / 2);
        }
        let weight = 0, remaining = 0, squared = 0;
        histogram.forEach((count, bin) => {
            const dwell = (bin + 0.5) * DWELL_BIN_S / 60;
            if (waited === undefined) {
                weight += count * dwell;
                squared += count * dwell * dwell;
            } else if (dwell > waited) {
                weight += count;
                remaining += count * (dwell - waited);
            }
        });
        if (weight === 0) return DWELL_BIN_S / 60 / 2;
        return waited === undefined ? squared / weight / 2 : remaining / weight;
    }

    function histogram_mean(histogram: number[]) {
        let total = 0, minutes = 0;
        histogram.forEach((count, bin) => {
            total += count;
            minutes += count * (bin + 0.5) * DWELL_BIN_S / 60;
        });
        return total > 0 ? minutes / total : 0;
    }

    // The learned dwells at a timepoint for a bus getting there at `arrived`, if there are enough of them.
    function hold_histogram(model: Model, network: Lessy.Network, stop_key: string, arrived: number) {
        const gap = schedule_gap(network.timepoints, stop_key, arrived);
        const histogram = gap !== undefined ? model.hold_histograms.get(hold_key(stop_key, gap)) : undefined;
        return histogram !== undefined && histogram.reduce((sum, count) => sum + count, 0) >= MIN_HISTOGRAM_DWELLS ? histogram : undefined;
    }

    // Travel speed on the leg into stop_key, from history of that leg; falls back to the source average.
    function leg_meters_per_min(model: Model, route: Lessy.Route, stop_key: string, timestamp: Date) {
        const sample = lookup_sample(model.segment_speeds, segment_key(route, stop_key), timestamp, true);
        const usual = sample !== null && sample.count >= MIN_SEGMENT_MINUTES ? sample.sum / sample.count : model.speed_mph[route.source] * METERS_PER_MILE / 60;
        return usual / model.pace[route.source];
    }

    function logit(p: number) {
        const clamped = Math.min(1 - 1e-4, Math.max(1e-4, p));
        return Math.log(clamped / (1 - clamped));
    }

    // Chance the bus logs off after visiting stop_key at `at`, having been on duty that long. Time on duty and hour of
    // day are each shrunk toward the stop's overall rate and shift its log-odds independently.
    export function logoff_probability_of(model: Model, bus_key: string, stop_key: string, at: Date, on_duty_minutes: number) {
        const keys = logoff_keys(stop_key, at, on_duty_minutes);
        const shrunk = (sample: Sample | undefined, prior: number) => ((sample?.sum ?? 0) + prior * LOGOFF_PRIOR_WEIGHT) / ((sample?.count ?? 0) + LOGOFF_PRIOR_WEIGHT);
        const base = shrunk(model.logoffs.get(keys.stop), model.terminal_priors.has(stop_key) ? TERMINAL_LOGOFF_PRIOR : STOP_LOGOFF_PRIOR);
        const by_duty = shrunk(model.logoffs.get(keys.duty), base);
        const by_hour = shrunk(model.logoffs.get(keys.hour), base);
        const by_bus = shrunk(bus_logoff_sample(model, bus_key, stop_key, at), base);
        return 1 / (1 + Math.exp(-(logit(by_duty) + logit(by_hour) + logit(by_bus) - 2 * logit(base))));
    }

    function travelled_m(previous: BusState, current: Pick<BusState, 'route' | 'path_m'>) {
        if (current.route === undefined || previous.route !== current.route) return undefined;
        if (previous.path_m === undefined || current.path_m === undefined) return undefined;
        return RoutePath.distance_ahead(current.route, previous.path_m, current.path_m);
    }

    function offset_minutes(timestamp: Date, now: Date) {
        return (timestamp.getTime() - now.getTime()) / MINUTE_MS;
    }

    function is_near_term(offset: number) {
        return Math.abs(offset) <= NEAR_TERM_MINUTES;
    }

    async function load_history(store: SnapshotStore, now: Date) {
        return await store.range(new Date(now.getTime() - HISTORY_DAYS * DAY_MS), now);
    }

    export async function record_snapshot(store: SnapshotStore, timestamp = new Date()): PromiseResult<Snapshot> {
        const snapshot: Snapshot = { timestamp, buses: await Lessy.all_buses(timestamp) };
        const appended = await store.append(snapshot);
        if ('error' in appended) return appended;
        return snapshot;
    }

    // Departures other buses are projected to make, so a bus knows how recently each stop it reaches was served.
    type Served = Map<string, { bus_key: string; at: number }[]>;

    function minutes_since_served(model: Model, served: Served | undefined, stop_key: string, bus_key: string, at: number) {
        let last = model.last_departure.get(stop_key);
        if (last !== undefined && last > at) last = undefined;
        for (const departure of served?.get(stop_key) ?? []) {
            if (departure.bus_key === bus_key || departure.at > at) continue;
            if (last === undefined || departure.at > last) last = departure.at;
        }
        return last !== undefined ? (at - last) / MINUTE_MS : undefined;
    }

    // The scheduled departure a bus ready to leave stop_key at `ready` (epoch ms) waits for, if it's early.
    function scheduled_departure(network: Lessy.Network, stop_key: string, ready: number) {
        const times = network.timepoints?.[stop_key];
        const next = times?.find(time => time >= ready);
        return next !== undefined && next - ready <= MAX_TIMEPOINT_HOLD_MINUTES * MINUTE_MS ? next : undefined;
    }

    // Minutes are measured from live_time, when the bus last reported.
    function journey(bus: Lessy.Bus, network: Lessy.Network, model: Model, live_time: Date, horizon_min: number, served?: Served): Journey | undefined {
        const route = RoutePath.find_route(network.routes, bus);
        const start_m = route && RoutePath.position(bus, route);
        if (route === undefined || start_m === undefined) return undefined;
        const bus_key = Lessy.key(bus);
        const demand_at = (stop_key: string, minutes: number): Demand => ({
            gap_minutes: minutes_since_served(model, served, stop_key, bus_key, live_time.getTime() + minutes * MINUTE_MS),
            passenger_count: bus.passenger_count,
            capacity: bus.capacity
        });
        // Minutes after live_time the bus can leave a stop it's ready to leave at `ready`, holding at timepoints.
        const leave = (stop_key: string, ready: number) => {
            const scheduled = bus.source === 'mountain_line' ? scheduled_departure(network, stop_key, live_time.getTime() + ready * MINUTE_MS) : undefined;
            return scheduled !== undefined ? Math.max(ready, (scheduled - live_time.getTime()) / MINUTE_MS) : ready;
        };

        const ahead = Object.entries(route.stop_distances_m)
            .map(([stop_key, stop_m]) => ({ stop_key, ahead_m: RoutePath.distance_ahead(route, start_m, stop_m) }))
            .filter((stop): stop is { stop_key: string, ahead_m: number } => stop.ahead_m !== undefined)
            .sort((a, b) => a.ahead_m - b.ahead_m);
        const is_current = (ahead_m: number) => ahead_m <= STOP_RADIUS_M || (route.loop && route.length_m - ahead_m <= STOP_RADIUS_M);

        const on_duty = (live_time.getTime() - (model.motion.get(bus_key)?.on_since ?? live_time.getTime())) / MINUTE_MS;
        let staying = 1;
        const logoff_at = (stop_key: string, arrive_min: number) => {
            const logoff_probability = logoff_probability_of(model, bus_key, stop_key, new Date(live_time.getTime() + arrive_min * MINUTE_MS), on_duty + arrive_min);
            staying *= 1 - logoff_probability;
            return { logoff_probability, gone_probability: 1 - staying, disappears: 1 - staying >= DISAPPEAR_THRESHOLD };
        };

        const events: StopEvent[] = [];
        let clock = 0;
        let travelled = 0;
        const current = ahead.find(stop => is_current(stop.ahead_m));
        let meters_per_min = model.speed_mph[bus.source] * METERS_PER_MILE / 60;
        if (current !== undefined) {
            const motion = model.motion.get(bus_key);
            const hold = hold_histogram(model, network, current.stop_key, motion?.stopped_since ?? live_time.getTime());
            const remaining = remaining_dwell_minutes(bus, current.stop_key, current.ahead_m <= STOP_RADIUS_M, model, live_time, demand_at(current.stop_key, 0), hold);
            clock = hold !== undefined ? remaining : leave(current.stop_key, remaining);
            const logoff = logoff_at(current.stop_key, 0);
            events.push({ stop_key: current.stop_key, travelled_m: 0, arrive_min: 0, depart_min: clock, ...logoff, current: true, meters_per_min });
            if (logoff.disappears) return { route, start_m, meters_per_min, events };
        }

        const laps = route.loop ? MAX_LAPS : 1;
        for (let lap = 0; lap < laps; lap++) {
            for (const stop of ahead) {
                if (lap === 0 && stop === current) continue;
                const stop_travelled = stop.ahead_m + lap * route.length_m;
                if (stop_travelled <= travelled) continue;
                meters_per_min = leg_meters_per_min(model, route, stop.stop_key, live_time);
                const arrive_min = clock + (stop_travelled - travelled) / meters_per_min;
                if (arrive_min > horizon_min) return { route, start_m, meters_per_min, events };
                const hold = hold_histogram(model, network, stop.stop_key, live_time.getTime() + arrive_min * MINUTE_MS);
                const depart_min = hold !== undefined
                    ? arrive_min + histogram_mean(hold)
                    : leave(stop.stop_key, arrive_min + expected_dwell_minutes(model, stop.stop_key, bus.source, live_time, demand_at(stop.stop_key, arrive_min)));
                const logoff = logoff_at(stop.stop_key, arrive_min);
                events.push({ stop_key: stop.stop_key, travelled_m: stop_travelled, arrive_min, depart_min, ...logoff, current: false, meters_per_min });
                if (logoff.disappears) return { route, start_m, meters_per_min, events };
                clock = depart_min;
                travelled = stop_travelled;
            }
        }
        return { route, start_m, meters_per_min, events };
    }

    const trips_cache = new WeakMap<Lessy.Live, { model: Model; network: Lessy.Network; live_time: number; trips: Map<string, Journey> }>();

    // Every fresh live bus's journey, keyed by bus. Projected once without knowing about the other buses, then
    // again with each stop's projected departures, so a bus close behind another finds fewer riders waiting
    // and skips more stops (which is how buses bunch). Cached per live fetch: every timeline frame shares it.
    function live_trips(live: Lessy.Live, network: Lessy.Network, model: Model, live_time: Date) {
        const cached = trips_cache.get(live);
        if (cached !== undefined && cached.model === model && cached.network === network && cached.live_time === live_time.getTime()) return cached.trips;
        const buses = live.buses.filter(bus => !is_stale(bus, live_time, 0));
        const horizon = NEAR_TERM_MINUTES + ARRIVAL_HORIZON_MINUTES;
        const project = (served?: Served) => {
            const trips = new Map<string, Journey>();
            for (const bus of buses) {
                const trip = journey(bus, network, model, live_time, horizon, served);
                if (trip !== undefined) trips.set(Lessy.key(bus), trip);
            }
            return trips;
        };
        const first = project();
        const served: Served = new Map();
        for (const [bus_key, trip] of first) {
            for (const event of trip.events) {
                const departures = served.get(event.stop_key) ?? [];
                departures.push({ bus_key, at: live_time.getTime() + event.depart_min * MINUTE_MS });
                served.set(event.stop_key, departures);
            }
        }
        const trips = project(served);
        trips_cache.set(live, { model, network, live_time: live_time.getTime(), trips });
        return trips;
    }

    function live_time_of(timestamp: Date, elapsed: number) {
        return new Date(timestamp.getTime() - elapsed * MINUTE_MS);
    }

    function live_minutes_until_bus(stop: Lessy.Stop, live: Lessy.Live, trips: Map<string, Journey>, elapsed: number) {
        const stop_key = Lessy.key(stop);
        const forecast = live.forecast_minutes[stop_key];
        if (forecast !== undefined && forecast >= elapsed) return forecast - elapsed;

        let best: number | undefined;
        for (const bus of live.buses) {
            if (bus.source !== stop.source) continue;
            const event = trips.get(Lessy.key(bus))?.events.find(event => event.stop_key === stop_key && event.arrive_min <= elapsed + NEAR_TERM_MINUTES);
            if (event === undefined || event.disappears || event.depart_min < elapsed) continue;
            const remaining = Math.max(0, event.arrive_min - elapsed);
            if (best === undefined || remaining < best) best = remaining;
        }
        return best;
    }

    export async function predict_stops(store: SnapshotStore, timestamp: Date): PromiseResult<PredictedStop[]> {
        const now = new Date();
        const offset = offset_minutes(timestamp, now);
        const [history, network, live] = await Promise.all([
            load_history(store, now),
            Lessy.network(timestamp),
            is_near_term(offset) ? Lessy.live(now) : undefined
        ]);
        if ('error' in history) return history;
        return predict_stops_with({ model: build_model(history, network), network, live, now }, timestamp);
    }

    // context.network should be the network active at timestamp; context.live is only used for near-term timestamps.
    export function predict_stops_with(context: Context, timestamp: Date): PredictedStop[] {
        const { model, network } = context;
        const offset = offset_minutes(timestamp, context.now ?? new Date());
        const live = is_near_term(offset) ? context.live : undefined;
        const elapsed = Math.max(0, offset);
        const trips = live && live_trips(live, network, model, live_time_of(timestamp, elapsed));
        const arrivals = live && upcoming_arrivals(live, trips!, model, timestamp, elapsed);

        return network.stops.map(stop => {
            const stop_key = Lessy.key(stop);
            const headway = lookup(model.headways, stop_key, timestamp);
            const live_minutes = live && live_minutes_until_bus(stop, live, trips!, elapsed);
            return {
                ...stop,
                predicted_waiting: lookup(model.boardings, stop_key, timestamp),
                minutes_until_bus: live_minutes ?? (headway !== null ? headway / 2 : null),
                upcoming: arrivals?.get(stop_key) ?? []
            };
        });
    }

    // Every live bus's arrivals (minutes after timestamp) within ARRIVAL_HORIZON_MINUTES, keyed by stop.
    // Buses predicted to end their trip at a stop are left out there, matching live_minutes_until_bus.
    function upcoming_arrivals(live: Lessy.Live, trips: Map<string, Journey>, model: Model, timestamp: Date, elapsed: number) {
        const arrivals = new Map<string, Arrival[]>();
        for (const bus of live.buses) {
            const trip = trips.get(Lessy.key(bus));
            if (trip === undefined) continue;
            const passed: string[] = [];
            for (const event of trip.events) {
                if (event.arrive_min - elapsed > ARRIVAL_HORIZON_MINUTES) break;
                if (!event.disappears && event.depart_min >= elapsed) {
                    const stop_arrivals = arrivals.get(event.stop_key) ?? [];
                    stop_arrivals.push({
                        bus_id: bus.id,
                        source: bus.source,
                        route_id: bus.route_id,
                        minutes: Math.max(0, event.arrive_min - elapsed),
                        passenger_count: projected_load(model, bus, passed, timestamp),
                        capacity: bus.capacity
                    });
                    arrivals.set(event.stop_key, stop_arrivals);
                }
                if (!event.current) passed.push(event.stop_key);
            }
        }
        for (const stop_arrivals of arrivals.values()) stop_arrivals.sort((a, b) => a.minutes - b.minutes);
        return arrivals;
    }

    // The bus's load after the stops it has passed, in order.
    function projected_load(model: Model, bus: Lessy.Bus, stop_keys: string[], timestamp: Date) {
        let load = bus.passenger_count;
        for (const stop_key of stop_keys) {
            const off = shrink(lookup_sample(model.alightings, stop_key, timestamp, true), DEFAULT_ALIGHT_SHARE);
            const on = lookup_sample(model.boardings, stop_key, timestamp, true);
            load = load * (1 - off) + (on !== null && on.count > 0 ? on.sum / on.count : 0);
        }
        return Math.min(bus.capacity, Math.max(0, load));
    }

    // A bus that hasn't reported in a while (parked, out of service) shouldn't be moved along its route.
    function is_stale(bus: Lessy.Bus, timestamp: Date, elapsed: number) {
        const live_time = timestamp.getTime() - elapsed * MINUTE_MS;
        return live_time - bus.last_updated.getTime() > STALE_REPORT_MINUTES * MINUTE_MS;
    }

    // Metres covered after `fraction` of the time a leg of `meters` from from_m takes, spending time in each bin in
    // proportion to how slow buses usually are there.
    function along_profile(model: Model, route: Lessy.Route, from_m: number, meters: number, fraction: number) {
        if (fraction <= 0 || meters <= 0) return 0;
        if (fraction >= 1) return meters;
        const average = model.speed_mph[route.source] * METERS_PER_MILE / 60;
        const pieces: { length: number; minutes: number }[] = [];
        each_bin(route, from_m, meters, (bin, length) => {
            const sample = model.profile.get(`${Lessy.key(route)}#${bin}`);
            const speed = ((sample?.sum ?? 0) + PROFILE_PRIOR_M) / ((sample?.count ?? 0) + PROFILE_PRIOR_M / average);
            pieces.push({ length, minutes: length / speed });
        });
        let target = fraction * pieces.reduce((sum, piece) => sum + piece.minutes, 0);
        let covered = 0;
        for (const piece of pieces) {
            if (target <= piece.minutes) return covered + piece.length * target / piece.minutes;
            target -= piece.minutes;
            covered += piece.length;
        }
        return meters;
    }

    function on_route(trip: Journey, travelled: number) {
        const moved = RoutePath.advance(trip.route, trip.start_m, travelled);
        return { ...moved.point, heading_deg: moved.heading, path_distance_m: moved.distance_m };
    }

    // A bus that has logged off drives from `from` to its yard (straight there: the road isn't known) and drops off the
    // feed when it usually does; `driven` minutes of the `total` drive are behind it.
    function to_garage(bus: Lessy.Bus, from: LatLon, garage: Garage | undefined, driven: number, total: number, timestamp: Date): Lessy.Bus | undefined {
        if (garage === undefined || driven >= total) return undefined;
        const fraction = driven / total;
        const heading = Math.atan2((garage.lon - from.lon) * Math.cos(from.lat * Math.PI / 180), garage.lat - from.lat) * 180 / Math.PI;
        return {
            ...bus,
            lat: from.lat + (garage.lat - from.lat) * fraction,
            lon: from.lon + (garage.lon - from.lon) * fraction,
            heading_deg: (heading + 360) % 360,
            path_distance_m: undefined,
            last_updated: timestamp
        };
    }

    // Mountain Line buses are drawn strictly on their route, even at their live position.
    function extrapolate_bus(bus: Lessy.Bus, trip: Journey | undefined, model: Model, timestamp: Date, elapsed: number): Lessy.Bus | undefined {
        if (trip === undefined) {
            // Left its route after serving it: on its way to the yard.
            const left_route_at = model.motion.get(Lessy.key(bus))?.left_route_at;
            const garage = model.garages.get(bus.source);
            if (left_route_at !== undefined && garage !== undefined) {
                if (elapsed <= 0) return { ...bus, path_distance_m: undefined, last_updated: timestamp };
                const driven = (bus.last_updated.getTime() - left_route_at) / MINUTE_MS;
                return to_garage(bus, bus, garage, elapsed, Math.max(MIN_GARAGE_REMAINING_MINUTES, garage.minutes - driven), timestamp);
            }
            // Off its route or not reporting: its raw distance along the route can't be trusted (parked buses report 0).
            return { ...bus, path_distance_m: undefined, last_updated: timestamp };
        }
        if (elapsed <= 0) return bus.source === 'mountain_line' ? { ...bus, ...on_route(trip, 0), last_updated: timestamp } : { ...bus, last_updated: timestamp };

        const passed: string[] = [];
        let travelled = 0;
        let moving_since = 0;
        let at_stop = false;
        let meters_per_min = trip.meters_per_min;
        let next: StopEvent | undefined;
        for (const event of trip.events) {
            if (elapsed < event.arrive_min) {
                meters_per_min = event.meters_per_min;
                next = event;
                break;
            }
            if (event.disappears && elapsed >= event.depart_min) {
                const at_stop = on_route(trip, event.travelled_m);
                return to_garage(bus, at_stop, model.garages.get(bus.source), elapsed - event.depart_min, model.garages.get(bus.source)?.minutes ?? 0, timestamp);
            }
            if (!event.current) passed.push(event.stop_key);
            travelled = event.travelled_m;
            moving_since = event.depart_min;
            if (elapsed <= event.depart_min) {
                at_stop = true;
                break;
            }
        }
        if (!at_stop && next !== undefined) {
            const fraction = (elapsed - moving_since) / (next.arrive_min - moving_since);
            travelled += along_profile(model, trip.route, trip.start_m + travelled, next.travelled_m - travelled, fraction);
        } else if (!at_stop) travelled += (elapsed - moving_since) * meters_per_min;

        return {
            ...bus,
            ...on_route(trip, travelled),
            passenger_count: projected_load(model, bus, passed, timestamp),
            last_updated: timestamp
        };
    }

    function historical_buses(model: Model, timestamp: Date): Lessy.Bus[] {
        const target = slot_of(timestamp);
        const same_weekday = model.layouts.get(`d${target.weekday}|${target.slot}`);
        const layout = same_weekday ?? [...model.layouts.values()]
            .filter(candidate => candidate.slot === target.slot && candidate.day_type === target.day_type)
            .sort((a, b) => b.day - a.day)[0];
        if (layout === undefined) return [];
        const occupancy_key = same_weekday !== undefined ? `d${target.weekday}|${target.slot}` : `${target.day_type}|${target.slot}`;
        const nearest = layout.snapshots.reduce((best, entry) => Math.abs(entry.minutes - target.minutes) < Math.abs(best.minutes - target.minutes) ? entry : best);

        return nearest.buses
            .filter(bus => Lessy.source_active(bus.source, timestamp))
            .map(bus => {
                const sample = model.occupancy.get(`${bus.source}|${occupancy_key}`);
                const ratio = sample !== undefined ? sample.sum / sample.count : bus.passenger_count / Math.max(1, bus.capacity);
                return { ...bus, passenger_count: ratio * bus.capacity, last_updated: timestamp };
            });
    }

    export async function predict_buses(store: SnapshotStore, timestamp: Date): PromiseResult<Lessy.Bus[]> {
        const now = new Date();
        const offset = offset_minutes(timestamp, now);
        if (!is_near_term(offset)) {
            const history = await load_history(store, now);
            if ('error' in history) return history;
            const network: Lessy.Network = { stops: [], routes: [] };
            return predict_buses_with({ model: build_model(history, network), network, now }, timestamp);
        }

        const [history, network, live] = await Promise.all([
            load_history(store, now),
            Lessy.network(now),
            Lessy.live(now)
        ]);
        if ('error' in history) return history;
        return predict_buses_with({ model: build_model(history, network), network, live, now }, timestamp);
    }

    // Near-term timestamps extrapolate context.live along context.network; later ones replay the model's historical layout.
    export function predict_buses_with(context: Context, timestamp: Date): Lessy.Bus[] {
        const { model, network, live } = context;
        const offset = offset_minutes(timestamp, context.now ?? new Date());
        if (!is_near_term(offset)) return historical_buses(model, timestamp);
        if (live === undefined) return [];
        const elapsed = Math.max(0, offset);
        const trips = live_trips(live, network, model, live_time_of(timestamp, elapsed));
        return live.buses
            .map(bus => extrapolate_bus(bus, trips.get(Lessy.key(bus)), model, timestamp, elapsed))
            .filter((bus): bus is Lessy.Bus => bus !== undefined);
    }

    // Where buses on this route usually crawl, from the learned speed profile.
    export function slow_zones(model: Model, route: Lessy.Route): SlowZone[] {
        const bins = Math.ceil(route.length_m / PROFILE_BIN_M);
        const speeds: (number | undefined)[] = [];
        for (let bin = 0; bin < bins; bin++) {
            const sample = model.profile.get(`${Lessy.key(route)}#${bin}`);
            speeds.push(sample !== undefined && sample.count >= MIN_PROFILE_MINUTES ? sample.sum / sample.count : undefined);
        }
        const known = speeds.filter((speed): speed is number => speed !== undefined).sort((a, b) => a - b);
        if (known.length === 0) return [];
        const typical = known[Math.floor(known.length / 2)];
        const to_mph = (meters_per_min: number) => meters_per_min * 60 / METERS_PER_MILE;

        const zones: SlowZone[] = [];
        let bin = 0;
        while (bin < bins) {
            if (!(speeds[bin]! < SLOW_ZONE_RATIO * typical)) {
                bin++;
                continue;
            }
            let meters = 0, minutes = 0;
            const from_m = bin * PROFILE_BIN_M;
            for (; bin < bins && speeds[bin]! < SLOW_ZONE_RATIO * typical; bin++) {
                const length = Math.min((bin + 1) * PROFILE_BIN_M, route.length_m) - bin * PROFILE_BIN_M;
                meters += length;
                minutes += length / speeds[bin]!;
            }
            const to_m = Math.min(bin * PROFILE_BIN_M, route.length_m);
            const delay_s = (minutes - meters / typical) * 60;
            if (delay_s < MIN_SLOW_ZONE_DELAY_S) continue;
            const stop = Object.entries(route.stop_distances_m)
                .filter(([, stop_m]) => stop_m >= from_m - STOP_RADIUS_M && stop_m <= to_m + STOP_RADIUS_M)
                .sort((a, b) => Math.abs(a[1] - (from_m + to_m) / 2) - Math.abs(b[1] - (from_m + to_m) / 2))[0];
            zones.push({ source: route.source, route_id: route.id, from_m, to_m, speed_mph: to_mph(meters / minutes), typical_mph: to_mph(typical), delay_s, stop_key: stop?.[0] });
        }
        return zones;
    }

    // Drops keyframes a straight line between their neighbours already reproduces within TRACK_TOLERANCE_M.
    function thin_track(points: TrackPoint[]) {
        if (points.length <= 2) return points;
        const off_line = (a: TrackPoint, b: TrackPoint, p: TrackPoint) => {
            const t = (p[0] - a[0]) / (b[0] - a[0]);
            const load_off = Math.abs(a[5] + (b[5] - a[5]) * t - p[5]) > 0.5;
            if (a[1] !== null && b[1] !== null && p[1] !== null) return load_off || Math.abs(a[1] + (b[1] - a[1]) * t - p[1]) > TRACK_TOLERANCE_M;
            if ((a[1] === null) !== (p[1] === null) || (b[1] === null) !== (p[1] === null)) return true;
            const expected = { lat: a[2] + (b[2] - a[2]) * t, lon: a[3] + (b[3] - a[3]) * t };
            return load_off || distance_m(expected, { lat: p[2], lon: p[3] }) > TRACK_TOLERANCE_M;
        };
        const kept: TrackPoint[] = [points[0]];
        let anchor = 0;
        for (let end = 2; end < points.length; end++) {
            for (let i = anchor + 1; i < end; i++) {
                if (!off_line(points[anchor], points[end], points[i])) continue;
                anchor = end - 1;
                kept.push(points[anchor]);
                break;
            }
        }
        kept.push(points[points.length - 1]);
        return kept;
    }

    // Every live bus's predicted path over the next horizon_s seconds from context.now, as keyframes plus the stops it
    // reaches, for a client to scrub through without asking again.
    export function predict_tracks(context: Context, horizon_s: number): Track[] {
        const { model, network, live } = context;
        if (live === undefined) return [];
        const now = context.now ?? new Date();
        const trips = live_trips(live, network, model, now);
        const tracks: Track[] = [];
        for (const bus of live.buses) {
            const trip = trips.get(Lessy.key(bus));
            const times = new Set<number>();
            for (let offset = 0; offset <= horizon_s; offset += TRACK_STEP_S) times.add(offset);
            for (const event of trip?.events ?? []) {
                for (const minutes of [event.arrive_min, event.depart_min]) {
                    if (minutes > 0 && minutes * 60 < horizon_s) times.add(minutes * 60);
                }
            }
            const points: TrackPoint[] = [];
            let along: number | undefined;
            let previous_m: number | undefined;
            let gone_s: number | undefined;
            for (const offset of [...times].sort((a, b) => a - b)) {
                const at = extrapolate_bus(bus, trip, model, new Date(now.getTime() + offset * 1000), offset / 60);
                if (at === undefined) {
                    gone_s = offset;
                    break;
                }
                let distance: number | null = null;
                const at_m = at.path_distance_m ?? (trip !== undefined && offset === 0 ? trip.start_m : undefined);
                if (trip !== undefined && at_m !== undefined) {
                    // Buses only move forward, so a drop in distance is a loop coming round again.
                    along = along === undefined ? at_m : along + (trip.route.loop ? ((at_m - previous_m! + trip.route.length_m) % trip.route.length_m) : at_m - previous_m!);
                    previous_m = at_m;
                    distance = along;
                }
                points.push([offset, distance, at.lat, at.lon, at.heading_deg, at.passenger_count]);
            }
            tracks.push({
                id: bus.id,
                source: bus.source,
                route_id: bus.route_id,
                capacity: bus.capacity,
                points: thin_track(points),
                events: (trip?.events ?? [])
                    .filter(event => event.arrive_min * 60 <= horizon_s)
                    .map(event => ({ stop_key: event.stop_key, arrive_s: Math.max(0, event.arrive_min * 60), depart_s: event.depart_min * 60, logoff_probability: event.logoff_probability, gone_probability: event.gone_probability })),
                gone_s
            });
        }
        return tracks;
    }
}
