import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { CookieJar } from "@common/utils/cookie_util";
import { Canvas } from "@origin/canvas/canvas";

const COURSE_ID = Number(process.argv[2] ?? 65276);
const CANVAS_HOST = process.env.CANVAS_HOST ?? Canvas.DEFAULT_HOST;
const INDEX_URL = process.env.INDEX_URL ?? "https://index.sumii.me";

interface QuestionAndAnswers {
    question: string;
    answers: string[];
    correct_answers: string[];
}

function question_key(question: string) {
    return question.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

const stdin_lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();

async function input(prompt: string) {
    process.stdout.write(prompt);
    const line = await stdin_lines.next();
    return line.done === true ? "" : String(line.value).trim();
}

async function main__canvas_quiz_bank() {
    const canvas_cookies = await input(`Canvas cookies for ${CANVAS_HOST}: `);
    if (canvas_cookies.length === 0) return console.error("No Canvas cookies given");
    const index_token = await input(`Index token for ${INDEX_URL} (empty to save locally): `);
    if (!Number.isInteger(COURSE_ID)) return console.error("Usage: node canvas_quiz.js <course_id>");
    const cookie_jar = CookieJar.fromString(canvas_cookies);

    const quizzes = await Canvas.get_quizzes({ course_id: COURSE_ID, cookie_jar, host: CANVAS_HOST });
    if ("error" in quizzes) return console.error(quizzes.error);

    const questions = new Map<string, QuestionAndAnswers>();
    for (const quiz of quizzes) {
        const result = await Canvas.get_quiz({ course_id: COURSE_ID, quiz_id: quiz.id, cookie_jar, host: CANVAS_HOST });
        if ("error" in result) {
            console.error(quiz.title, result.error.message);
            continue;
        }
        for (const question of result.questions) {
            const key = question_key(question.text);
            const existing = questions.get(key);
            const correct_answers = question.correct_answers.map(answer => answer.text);
            if (existing !== undefined && existing.correct_answers.length >= correct_answers.length) continue;
            questions.set(key, {
                question: question.text,
                answers: question.answers.map(answer => answer.text),
                correct_answers
            });
        }
    }

    const all_questions = [...questions.values()];
    console.log(`${all_questions.length} unique questions from ${quizzes.length} quizzes`);

    if (index_token.length === 0) {
        const out_file = `canvas_quiz_${COURSE_ID}.json`;
        writeFileSync(out_file, JSON.stringify(all_questions, null, 2));
        return console.log(`No token given, saved to ${out_file} instead of uploading`);
    }
    const upload = await fetch(`${INDEX_URL}/questions`, {
        method: "POST",
        headers: { "content-type": "application/json", "authorization": `Bearer ${index_token}` },
        body: JSON.stringify(all_questions)
    });
    console.log(`Upload to ${INDEX_URL}: ${upload.status}`, await upload.json());
}

main__canvas_quiz_bank().finally(() => process.stdin.destroy());
