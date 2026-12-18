/** One error format everywhere (spec §14.3): application/problem+json. */

export interface PathError {
	path: string;
	code: string;
	message: string;
	ruleId?: string;
}

export interface Problem {
	type: string;
	title: string;
	status: number;
	detail?: string;
	errors?: PathError[];
	/** MCP only: the obvious next tool to call (§10.2). */
	nextTool?: string;
}

const BASE = 'https://sharable.work/problems/';

export const ProblemTypes = {
	validation: { type: `${BASE}validation`, title: "Can't save", status: 422 },
	notFound: { type: `${BASE}not-found`, title: 'Not found', status: 404 },
	forbidden: { type: `${BASE}forbidden`, title: 'Not allowed', status: 403 },
	unauthorized: { type: `${BASE}unauthorized`, title: 'Sign in required', status: 401 },
	conflict: { type: `${BASE}conflict`, title: 'Changed by someone else', status: 409 },
	badRequest: { type: `${BASE}bad-request`, title: 'Bad request', status: 400 },
	invalidDefinition: { type: `${BASE}invalid-definition`, title: 'Invalid definition', status: 422 },
	internal: { type: `${BASE}internal`, title: 'Something went wrong', status: 500 },
	unavailable: { type: `${BASE}unavailable`, title: 'Not available', status: 503 },
	tooManyRequests: { type: `${BASE}too-many-requests`, title: 'Too many requests', status: 429 },
	gone: { type: `${BASE}gone`, title: 'No longer served', status: 410 },
} as const;
export type ProblemKind = keyof typeof ProblemTypes;

/** Throwable carrier of a Problem. Every layer throws this; the API serialises it. */
export class ProblemError extends Error {
	readonly problem: Problem;
	constructor(kind: ProblemKind, detail?: string, errors?: PathError[], extra?: Partial<Problem>) {
		const base = ProblemTypes[kind];
		super(detail ?? base.title);
		this.name = 'ProblemError';
		this.problem = { ...base, detail, ...(errors?.length ? { errors } : {}), ...extra };
	}
	get status(): number {
		return this.problem.status;
	}
}

export function isProblemError(e: unknown): e is ProblemError {
	return e instanceof ProblemError || (e instanceof Error && e.name === 'ProblemError' && 'problem' in e);
}

export function validationProblem(errors: PathError[], detail?: string): ProblemError {
	return new ProblemError(
		'validation',
		detail ?? (errors.length === 1 ? errors[0].message : `${errors.length} problems need fixing.`),
		errors,
	);
}
