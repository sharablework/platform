/** Errors as application/problem+json (§14.3), from every route. */
import { isProblemError, type Problem, ProblemError, ProblemTypes } from '@sharablework/metadata';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';

export function problemResponse(c: Context, problem: Problem): Response {
	return c.newResponse(JSON.stringify(problem), problem.status as 400, { 'content-type': 'application/problem+json' });
}

export function toProblem(err: unknown): Problem {
	if (isProblemError(err)) return err.problem;
	if (err instanceof HTTPException) {
		const kind =
			err.status === 401
				? 'unauthorized'
				: err.status === 403
					? 'forbidden'
					: err.status === 404
						? 'notFound'
						: 'badRequest';
		return { ...ProblemTypes[kind], status: err.status, detail: err.message };
	}
	if (err instanceof SyntaxError) return new ProblemError('badRequest', 'The request body is not valid JSON.').problem;
	return { ...ProblemTypes.internal, detail: 'Something went wrong on our side. Try again in a moment.' };
}

export function onError(err: unknown, c: Context): Response {
	const problem = toProblem(err);
	if (problem.status >= 500) console.error(err);
	return problemResponse(c, problem);
}
