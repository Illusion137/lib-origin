export type QuizType = 'practice_quiz' | 'assignment' | 'graded_survey' | 'survey';

export interface Quiz {
	id: number;
	title: string;
	html_url: string;
	mobile_url: string;
	description: string | null;
	quiz_type: QuizType;
	assignment_id: number | null;
	assignment_group_id: number | null;
	time_limit: number | null;
	shuffle_answers: boolean;
	hide_results: 'always' | 'until_after_last_attempt' | null;
	show_correct_answers: boolean;
	show_correct_answers_last_attempt: boolean;
	show_correct_answers_at: string | null;
	hide_correct_answers_at: string | null;
	one_time_results: boolean;
	allowed_attempts: number;
	one_question_at_a_time: boolean;
	question_count: number;
	points_possible: number | null;
	cant_go_back: boolean;
	access_code: string | null;
	ip_filter: string | null;
	due_at: string | null;
	lock_at: string | null;
	unlock_at: string | null;
	published: boolean;
	locked_for_user: boolean;
	lock_explanation?: string;
}

export interface QuizSubmission {
	id: number;
	user_id: number;
	submission_id: number | null;
	quiz_id: number;
	quiz_points_possible: number;
	quiz_version: number;
	attempt: number;
	started_at: string | null;
	finished_at: string | null;
	end_at: string | null;
	kept_score: number | null;
	score: number | null;
	workflow_state: 'untaken' | 'pending_review' | 'complete' | 'settings_only' | 'preview';
	time_spent: number | null;
	attempts_left: number;
	html_url: string;
	result_url: string;
}

export interface QuizSubmissionsResponse {
	quiz_submissions: QuizSubmission[];
}

export type QuestionType
	= | 'calculated_question'
		| 'essay_question'
		| 'file_upload_question'
		| 'fill_in_multiple_blanks_question'
		| 'matching_question'
		| 'multiple_answers_question'
		| 'multiple_choice_question'
		| 'multiple_dropdowns_question'
		| 'numerical_question'
		| 'short_answer_question'
		| 'text_only_question'
		| 'true_false_question';

export interface QuestionAnswer {
	id: number;
	text?: string;
	html?: string;
	weight?: number;
	comments?: string;
	blank_id?: string;
	match_id?: number;
	left?: string;
	right?: string;
	exact?: number;
	margin?: number;
	start?: number;
	end?: number;
}

export interface QuestionMatch {
	match_id: number;
	text: string;
}

export interface QuizQuestion {
	id: number;
	quiz_id: number;
	position: number | null;
	quiz_group_id: number | null;
	question_name: string;
	question_type: QuestionType;
	question_text: string;
	points_possible?: number;
	answers?: QuestionAnswer[];
	matches: QuestionMatch[] | null;
}

export interface SubmissionDataEntry {
	question_id: number;
	correct: boolean | 'partial' | 'undefined' | 'defined';
	points: number;
	answer_id?: number;
	text?: string;
	[key: `answer_${string}`]: string | number | undefined;
}

export interface SubmissionVersion {
	attempt: number | null;
	submission_data?: SubmissionDataEntry[];
}

export interface AssignmentSubmission extends SubmissionVersion {
	submission_history?: SubmissionVersion[];
}

export interface QuizAnswerResult {
	id: number;
	text: string;
	html?: string;
	is_correct: boolean | undefined;
	is_selected: boolean;
}

export interface SelectedMatch {
	answer_id: number;
	match_id: number;
	match_text: string | undefined;
}

export interface QuizQuestionResult {
	id: number;
	position: number | null;
	name: string;
	type: QuestionType;
	text: string;
	points_possible: number | undefined;
	points: number | undefined;
	correct: boolean | 'partial' | undefined;
	answers: QuizAnswerResult[];
	correct_answers: QuizAnswerResult[];
	selected_answers: QuizAnswerResult[];
	selected_text: string | undefined;
	matches: QuestionMatch[] | null;
	selected_matches: SelectedMatch[];
}

export interface QuizResult {
	quiz: Quiz;
	submission: QuizSubmission;
	questions: QuizQuestionResult[];
}
