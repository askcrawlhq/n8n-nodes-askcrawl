import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, sleep } from 'n8n-workflow';

export const BASE_URL = 'https://api.askcrawl.com';
const ATTEMPTS = 3;

interface Reply {
	statusCode: number;
	body: IDataObject;
}

export interface RequestOptions {
	body?: IDataObject;
	qs?: IDataObject;
	headers?: Record<string, string>;
	timeoutSeconds?: number;
}

/**
 * One AskCrawl API call. Errors become NodeApiError with the API's code and message.
 *
 * Retries follow the error's own `retry` hint. Every charged request carries an Idempotency-Key, so repeating it is
 * charged at most once; reads and free requests are always safe to repeat.
 */
export async function askCrawlRequest(
	this: IExecuteFunctions,
	method: IHttpRequestMethods,
	path: string,
	itemIndex: number,
	{ body, qs, headers = {}, timeoutSeconds = 60 }: RequestOptions = {},
): Promise<IDataObject> {
	const options: IHttpRequestOptions = {
		method,
		url: `${BASE_URL}${path}`,
		headers: { Accept: 'application/json', 'X-Source': 'n8n', ...headers },
		qs,
		body,
		json: true,
		timeout: timeoutSeconds * 1000,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};
	for (let attempt = 1; ; attempt++) {
		let reply: Reply;
		try {
			reply = (await this.helpers.httpRequestWithAuthentication.call(
				this,
				'askCrawlApi',
				options,
			)) as Reply;
		} catch (error) {
			if (attempt >= ATTEMPTS)
				throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex });
			await sleep(2000 * attempt);
			continue;
		}
		if (reply.statusCode < 400) return reply.body;
		const payload = (
			typeof reply.body === 'object' && reply.body !== null ? reply.body : {}
		) as IDataObject;
		const retry = payload.retry;
		if ((retry === 'yes' || retry === 'same_key') && attempt < ATTEMPTS) {
			const after =
				typeof payload.retry_after_seconds === 'number' ? payload.retry_after_seconds : 2 * attempt;
			await sleep(Math.min(after, 30) * 1000);
			continue;
		}
		const code = typeof payload.code === 'string' ? payload.code : `http_${reply.statusCode}`;
		const message =
			typeof payload.message === 'string' ? payload.message : `HTTP ${reply.statusCode}`;
		throw new NodeApiError(this.getNode(), payload as JsonObject, {
			itemIndex,
			httpCode: String(reply.statusCode),
			message: `${code}: ${message}`,
			description:
				(typeof payload.docs_url === 'string' ? `${payload.docs_url} ` : '') +
				(payload.charged === false ? 'Nothing was charged.' : ''),
		});
	}
}

/** The `data.item` of a reply. */
export const itemOf = (reply: IDataObject): IDataObject =>
	(reply.data as IDataObject).item as IDataObject;

/**
 * Checks a job until no answer is pending, waiting `retry_after_seconds` between checks, for at most `maxMinutes`.
 * Returns the last job seen, finished or not.
 */
export async function pollJob(
	this: IExecuteFunctions,
	jobId: string,
	itemIndex: number,
	maxMinutes: number,
	first?: IDataObject,
): Promise<IDataObject> {
	const deadline = Date.now() + maxMinutes * 60_000;
	let job =
		first ??
		itemOf(
			await askCrawlRequest.call(this, 'GET', `/v1/jobs/${encodeURIComponent(jobId)}`, itemIndex),
		);
	for (;;) {
		const pending = (job.counts as IDataObject | undefined)?.pending;
		if (pending === 0) return job;
		const pause = Math.max(
			1,
			typeof job.retry_after_seconds === 'number' ? job.retry_after_seconds : 15,
		);
		if (Date.now() + pause * 1000 > deadline) return job;
		await sleep(pause * 1000);
		job = itemOf(
			await askCrawlRequest.call(this, 'GET', `/v1/jobs/${encodeURIComponent(jobId)}`, itemIndex),
		);
	}
}

/** Every answer of a job, following the pages, or the first `limit`. */
export async function listAnswers(
	this: IExecuteFunctions,
	jobId: string,
	itemIndex: number,
	limit?: number,
): Promise<IDataObject[]> {
	const answers: IDataObject[] = [];
	let cursor: string | undefined;
	do {
		const reply = await askCrawlRequest.call(this, 'GET', '/v1/answers', itemIndex, {
			qs: { job_id: jobId, ...(cursor ? { cursor } : {}) },
		});
		answers.push(...((reply.data as IDataObject).items as IDataObject[]));
		const next = (reply.page as IDataObject | undefined)?.next_cursor;
		cursor = typeof next === 'string' && next ? next : undefined;
	} while (cursor && (limit === undefined || answers.length < limit));
	return limit === undefined ? answers : answers.slice(0, limit);
}
