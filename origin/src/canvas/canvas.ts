import rozfetch from '@common/rozfetch';
import { encode_params } from '@common/utils/fetch_util';
import { generror } from '@common/utils/error_util';
import type { BaseOpts, PromiseResult } from '@common/types';
import type { AssignmentSubmission, QuestionAnswer, Quiz, QuizAnswerResult, QuizQuestion, QuizQuestionResult, QuizResult, QuizSubmission, QuizSubmissionsResponse, SelectedMatch, SubmissionDataEntry } from './types';

export namespace Canvas {
	export const DEFAULT_HOST = 'canvas.nau.edu';
	type CanvasOpts = BaseOpts & { host?: string };
	type AnswerMarkers = Map<number, string[]>;
	type NormalizedQuestion = QuizQuestion & { answers: QuestionAnswer[] };

	const FREE_TEXT_TYPES = new Set(['essay_question', 'short_answer_question', 'numerical_question', 'calculated_question']);

	function get_headers(opts: CanvasOpts, accept = 'application/json') {
		return {
			'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
			'accept': accept,
			'accept-language': 'en-US,en;q=0.9',
			'cache-control': 'no-cache',
			'pragma': 'no-cache',
			'cookie': opts.cookie_jar?.toString() ?? ''
		};
	}
	function base_url(opts: CanvasOpts) {
		return `https://${opts.host ?? DEFAULT_HOST}`;
	}
	function next_link(link_header: string | null) {
		return link_header?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
	}
	async function api_get<T extends Record<any, any>>(path: string, params: Record<string, unknown>, opts: CanvasOpts): PromiseResult<T> {
		const query = encode_params(params);
		const response = await rozfetch<T>(`${base_url(opts)}/api/v1/${path}${query.length > 0 ? `?${query}` : ''}`, {
			headers: get_headers(opts),
			...opts.fetch_opts
		});
		if ('error' in response) return response;
		return await response.json();
	}
	async function api_get_all<T>(path: string, params: Record<string, unknown>, opts: CanvasOpts): PromiseResult<T[]> {
		const items: T[] = [];
		let url: string | undefined = `${base_url(opts)}/api/v1/${path}?${encode_params({ per_page: 100, ...params })}`;
		while (url !== undefined) {
			const response = await rozfetch<T[]>(url, {
				headers: get_headers(opts),
				...opts.fetch_opts
			});
			if ('error' in response) return response;
			const page = await response.json();
			if ('error' in page) return page;
			items.push(...page);
			url = next_link(response.headers.get('link'));
		}
		return items;
	}

	export async function get_quizzes(opts: CanvasOpts & { course_id: number | string }) {
		return await api_get_all<Quiz>(`courses/${opts.course_id}/quizzes`, {}, opts);
	}

	async function get_answer_markers(opts: CanvasOpts & { course_id: number | string; quiz_id: number | string; submission: QuizSubmission }): PromiseResult<AnswerMarkers> {
		const params = { quiz_submission_id: opts.submission.id, version: opts.submission.attempt };
		const response = await rozfetch(`${base_url(opts)}/courses/${opts.course_id}/quizzes/${opts.quiz_id}/history?${encode_params(params)}`, {
			headers: get_headers(opts, 'text/html'),
			...opts.fetch_opts
		});
		if ('error' in response) return response;
		const html = await response.text();
		const markers: AnswerMarkers = new Map();
		for (const match of html.matchAll(/<div class="(answer\b[^"]*)"\s+id="answer_(\d+)"/g)) {
			markers.set(Number(match[2]), match[1].split(/\s+/).filter(cls => cls.length > 0));
		}
		return markers;
	}

	function selected_from_submission(question: NormalizedQuestion, entry: SubmissionDataEntry | undefined) {
		const selected_ids = new Set<number>();
		const selected_matches: SelectedMatch[] = [];
		if (entry === undefined) return { selected_ids, selected_matches, selected_text: undefined };
		if (typeof entry.answer_id === 'number') selected_ids.add(entry.answer_id);
		for (const [key, value] of Object.entries(entry)) {
			const answer_key = /^answer_(\d+)$/.exec(key);
			if (answer_key !== null && value !== undefined && value !== '') {
				if (question.question_type === 'multiple_answers_question' && String(value) === '1') selected_ids.add(Number(answer_key[1]));
				if (question.question_type === 'matching_question') selected_matches.push({ answer_id: Number(answer_key[1]), match_id: Number(value), match_text: question.matches?.find(match => match.match_id === Number(value))?.text });
			}
			if (key.startsWith('answer_id_for_') && value !== undefined && value !== '') selected_ids.add(Number(value));
		}
		const selected_text = FREE_TEXT_TYPES.has(question.question_type) ? entry.text : undefined;
		return { selected_ids, selected_matches, selected_text };
	}

	function answer_correctness(question: NormalizedQuestion, entry: SubmissionDataEntry | undefined, selected_ids: Set<number>, markers: AnswerMarkers) {
		const correctness = new Map<number, boolean | undefined>();
		const has_weights = question.answers.some(answer => answer.weight !== undefined);
		const has_markers = question.answers.some(answer => markers.get(answer.id)?.includes('correct_answer'));
		const single_choice = question.question_type === 'multiple_choice_question' || question.question_type === 'true_false_question';
		for (const answer of question.answers) {
			if (has_weights) correctness.set(answer.id, (answer.weight ?? 0) > 0);
			else if (has_markers) correctness.set(answer.id, markers.get(answer.id)?.includes('correct_answer') ?? false);
			else if (entry?.correct === true && (single_choice || question.question_type === 'multiple_answers_question')) correctness.set(answer.id, selected_ids.has(answer.id));
			else if (entry?.correct === false && selected_ids.has(answer.id)) correctness.set(answer.id, false);
			else if (entry?.correct === false && question.question_type === 'true_false_question' && selected_ids.size > 0) correctness.set(answer.id, true);
			else correctness.set(answer.id, undefined);
		}
		return correctness;
	}

	function build_question_result(question: NormalizedQuestion, entry: SubmissionDataEntry | undefined, markers: AnswerMarkers): QuizQuestionResult {
		const { selected_ids, selected_matches, selected_text } = selected_from_submission(question, entry);
		if (entry === undefined) {
			for (const answer of question.answers) {
				if (markers.get(answer.id)?.includes('selected_answer')) selected_ids.add(answer.id);
			}
		}
		const correctness = answer_correctness(question, entry, selected_ids, markers);
		const answers: QuizAnswerResult[] = question.answers.map(answer => ({
			id: answer.id,
			text: answer.text ?? answer.left ?? '',
			html: answer.html,
			is_correct: correctness.get(answer.id),
			is_selected: selected_ids.has(answer.id)
		}));
		return {
			id: question.id,
			position: question.position,
			name: question.question_name,
			type: question.question_type,
			text: question.question_text,
			points_possible: question.points_possible,
			points: entry?.points,
			correct: typeof entry?.correct === 'boolean' || entry?.correct === 'partial' ? entry.correct : undefined,
			answers,
			correct_answers: answers.filter(answer => answer.is_correct === true),
			selected_answers: answers.filter(answer => answer.is_selected),
			selected_text,
			matches: question.matches,
			selected_matches
		};
	}

	async function get_submission_data(opts: CanvasOpts & { course_id: number | string; quiz: Quiz; submission: QuizSubmission }): PromiseResult<SubmissionDataEntry[] | undefined> {
		if (opts.quiz.assignment_id === null) return undefined;
		const assignment_submission = await api_get<AssignmentSubmission>(`courses/${opts.course_id}/assignments/${opts.quiz.assignment_id}/submissions/self`, { 'include[]': 'submission_history' }, opts);
		if ('error' in assignment_submission) return assignment_submission;
		const history = assignment_submission.submission_history ?? [assignment_submission];
		const version = history.find(item => item.attempt === opts.submission.attempt) ?? history.at(-1);
		return version?.submission_data;
	}

	export async function get_quiz(opts: CanvasOpts & { course_id: number | string; quiz_id: number | string; attempt?: number }): PromiseResult<QuizResult> {
		const quiz = await api_get<Quiz>(`courses/${opts.course_id}/quizzes/${opts.quiz_id}`, {}, opts);
		if ('error' in quiz) return quiz;

		const submissions = await api_get<QuizSubmissionsResponse>(`courses/${opts.course_id}/quizzes/${opts.quiz_id}/submissions`, {}, opts);
		if ('error' in submissions) return submissions;
		const submission = opts.attempt === undefined
			? submissions.quiz_submissions.at(-1)
			: submissions.quiz_submissions.find(item => item.attempt === opts.attempt);
		if (submission === undefined) return generror('Canvas: no quiz submission found', 'LOW', { course_id: opts.course_id, quiz_id: opts.quiz_id, attempt: opts.attempt });

		const questions = await api_get_all<QuizQuestion>(`courses/${opts.course_id}/quizzes/${opts.quiz_id}/questions`, {
			quiz_submission_id: submission.id,
			quiz_submission_attempt: submission.attempt
		}, opts);
		if ('error' in questions) return questions;

		const submission_data = await get_submission_data({ ...opts, quiz, submission });
		if (submission_data !== undefined && 'error' in submission_data) return submission_data;

		const markers = await get_answer_markers({ ...opts, submission });
		if ('error' in markers) return markers;

		const entries = new Map((submission_data ?? []).map(entry => [entry.question_id, entry]));
		const question_results = questions
			.toSorted((a, b) => (a.position ?? 0) - (b.position ?? 0))
			.map(question => build_question_result({ ...question, answers: question.answers ?? [] }, entries.get(question.id), markers));

		return { quiz, submission, questions: question_results };
	}
}
