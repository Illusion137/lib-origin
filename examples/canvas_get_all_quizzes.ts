import "dotenv/config";
import { load_native_fs } from "@native/fs/fs";
import { refetch_env } from "@common/set_env_cookies";
import { CookieJar } from "@common/utils/cookie_util";
import { Canvas } from "@origin/index";

const COURSE_ID = 65276;

async function main__canvas_get_all_quizzes() {
    await load_native_fs();
    await refetch_env();
    const cookie_jar = CookieJar.fromString(process.env.CANVAS_COOKIES);

    const quizzes = await Canvas.get_quizzes({ course_id: COURSE_ID, cookie_jar });
    if ("error" in quizzes) return console.error(quizzes.error);
    console.log(quizzes.map(quiz => ({ id: quiz.id, title: quiz.title, question_count: quiz.question_count })));

    for (const quiz of quizzes) {
        const result = await Canvas.get_quiz({ course_id: COURSE_ID, quiz_id: quiz.id, cookie_jar });
        if ("error" in result) {
            console.error(quiz.title, result.error.message);
            continue;
        }
        console.log(`\n# ${result.quiz.title} (${result.submission.score}/${result.submission.quiz_points_possible})`);
        for (const question of result.questions) {
            console.log({
                question: question.text,
                answers: question.answers.map(answer => answer.text),
                correct: question.correct_answers.map(answer => answer.text),
                selected: question.selected_text ?? question.selected_answers.map(answer => answer.text),
                was_correct: question.correct
            });
        }
    }
}

main__canvas_get_all_quizzes();
