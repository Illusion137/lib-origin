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

const CS460_QUIZ_13: [string, boolean][] = [
    ["The problem with Intra-AS routing algorithms is that they don't scale.", true],
    ["The problem with Inter-AS routing algorithms is that they don't scale.", false],
    ["Inter-AS routing is routing between networks in the sense of IP-defined networks.", false],
    ["Intra-AS routing is routing between networks in the sense of IP-defined networks.", true],
    ["The problem with Intra-AS routing algorithms is that they don't take into account the administrative autonomy of ISPs.", true],
    ["The problem with Inter-AS routing algorithms is that they don't take into account the administrative autonomy of ISPs.", false],
    ["The main goal of Inter-AS routing algorithms is to obtain “reachability” information.", true],
    ["The main goal of Inter-AS routing algorithms is to obtain routes with the least number of hops.", false],
    ["For the Internet, it is absolutely essential that all ASs run the same one Inter-AS routing algorithm.", true],
    ["An AS can use a single intra-AS routing protocol throughout the AS.", true],
    ["Within an AS, different Intra-AS routing algorithms may be run.", true],
    ["In different ASs, different Intra-AS routing algorithms may be run, even if the different ASs belong to the same ISP.", true],
    ["In Inter-AS routing, to compute the “best route” to certain IP prefixes, both performance costs and “political decisions” may be considered.", true],
    ["ASs are addressed using ASNs (autonomous system numbers).", true],
    ["ASs are addressed using IP addresses.", false],
    ["ASs are composed of “internal routers” and “gateway routers.”", true],
    ["In BGP, both internal and gateway routers advertise prefix reachability information by way of TCP connections.", true],
    ["In BGP, both internal and gateway routers advertise prefix reachability information by way of UDP connections on port 179.", false],
    ["In BGP jargon, a “route” is a set of pieces of information, consisting of a prefix plus attributes.", true],
    ["With hot potato routing, a router selects the route for an IP prefix whose exit router has the lowest routing cost within its own AS.", true],
    ["An AS may have one or more Next-Hop routers.", true],
    ["BGP has two parts, i.e. eBGP (external BGP) and lBGP (local BGP).", false],
    ["BGP has two parts, i.e. eBGP and iBGP.", true],
    ["From the standpoint of an AS, a Next-Hop router is the router beginning a path in a route. That router is located in an adjacent/neighboring AS.", true],
    ["From the standpoint of an AS, a Next-Hop router is the router beginning a path in a route. That router is located in the same AS.", false],
    ["In BGP, when routes need to be eliminated in the face of a number of alternative routes, policy decisions take precedence over shortest AS paths and hot potato routing.", true],
    ["In BGP, when routes need to be eliminated in the face of a number of alternative routes, hot potato routing takes precedence over shortest AS paths.", false],
    ["ICMP is used for error reporting, e.g. when a host or switch cannot be reached.", false],
    ["ICMP is used for error reporting, e.g. when a host or router cannot be reached.", true],
    ["The ping service is used to see if a host with a given IP address is reachable. It is implemented by way of UDP messages.", false],
    ["The ping service is used to see if a host with a given IP address is reachable. It is implemented by way of ICMP messages.", true],
    ["The ping service is used to trace the route to a host with a given IP address.", false],
    ["The traceroute utility is used to trace the route to a host with a given IP address. It is implemented using both UDP and ICMP.", true],
    ["The traceroute utility is used to trace the route to a host with a given IP address. All messages sent are ICMP messages.", false],
    ["In the implementation of the traceroute utility, ascendingly assigned TTLs to UDP packets are essential to the correct working of the utility.", true],
    ["Per one run of the traceroute utility, potentially many UDP packets may be sent, but only one ICMP message.", false],
    ["With hot potato routing, a router selects the route with the lowest total cost from itself to the destination network.", false]
];

const EMBEDDED_QUESTIONS: QuestionAndAnswers[] = CS460_QUIZ_13.map(([question, correct]) => ({
    question,
    answers: ["True", "False"],
    correct_answers: [correct ? "True" : "False"]
}));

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

    for (const question of EMBEDDED_QUESTIONS) {
        const key = question_key(question.question);
        const existing = questions.get(key);
        if (existing !== undefined && existing.correct_answers.length >= question.correct_answers.length) continue;
        questions.set(key, question);
    }

    const all_questions = [...questions.values()];
    console.log(`${all_questions.length} unique questions from ${quizzes.length} quizzes and ${EMBEDDED_QUESTIONS.length} embedded questions`);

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
