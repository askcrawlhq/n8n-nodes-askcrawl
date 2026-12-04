// Offline tests of the built node: a fake HTTP layer stands in for the AskCrawl API, so nothing is charged.
// Run with `npm test` (it builds first).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { AskCrawl } = require('../dist/nodes/AskCrawl/AskCrawl.node.js');
const { AskCrawlApi } = require('../dist/credentials/AskCrawlApi.credentials.js');

const job = (pending, extra = {}) => ({
	id: 'job_1',
	status: pending ? 'running' : 'completed',
	total: 2,
	max_charge: '0.0036',
	charged: pending ? '0' : '0.0036',
	counts: { answered: 2 - pending, no_answer: 0, refused: 0, failed: 0, pending },
	retry_after_seconds: pending ? 1 : null,
	...extra,
});
const ok = (item) => [200, { code: 'ok', request_id: 'r', data: { item } }];

// routes: "METHOD /path" → list of [status, body]; the last one repeats.
function harness(params, routes, { items = [{ json: {} }], continueOnFail = false, runIndex = 0 } = {}) {
	const calls = [];
	const context = {
		getInputData: () => items,
		getNodeParameter: (name, _index, fallback) => (name in params ? params[name] : fallback),
		getNode: () => ({ id: 'node1', name: 'AskCrawl', type: 'n8n-nodes-askcrawl.askCrawl', typeVersion: 1, position: [0, 0], parameters: {} }),
		getExecutionId: () => 'exec1',
		getWorkflowDataProxy: () => ({ $runIndex: runIndex }),
		continueOnFail: () => continueOnFail,
		helpers: {
			async httpRequestWithAuthentication(credential, options) {
				const url = new URL(options.url);
				const key = `${options.method} ${url.pathname}`;
				calls.push({ credential, key, ...options });
				const replies = routes[key];
				if (!replies) throw new Error(`unexpected ${key}`);
				const [statusCode, body] = replies.length > 1 ? replies.shift() : replies[0];
				return { statusCode, body, headers: {} };
			},
		},
	};
	return { calls, run: () => new AskCrawl().execute.call(context) };
}

test('the credential sends a Bearer key and is tested on the free account endpoint', () => {
	const credential = new AskCrawlApi();
	assert.equal(credential.name, 'askCrawlApi');
	assert.equal(credential.authenticate.properties.headers.Authorization, '=Bearer {{$credentials.apiKey}}');
	assert.deepEqual(credential.test.request, { baseURL: 'https://api.askcrawl.com', url: '/v1/account' });
	assert.equal(credential.properties[0].typeOptions.password, true);
});

test('only open platforms are listed, and every data endpoint', () => {
	const { properties, usableAsTool } = new AskCrawl().description;
	assert.equal(usableAsTool, true);
	const engines = properties.find((each) => each.name === 'engines').options.map((each) => each.value);
	assert.equal(engines.length, 33);
	for (const paused of ['zhihu.zhida', 'grok.web', 'weibo.ai_search', 'wechat.ai_search']) assert.ok(!engines.includes(paused), paused);
	assert.ok(engines.includes('chatgpt.web') && engines.includes('google.ai_overview'));
	assert.ok(engines.includes('amazon.assistant') && engines.includes('doubao.web_signed_out'));
	assert.equal(properties.find((each) => each.name === 'endpoint').options.length, 24);
});

test('quote is free and sends the job parameters', async () => {
	const t = harness(
		{
			resource: 'job',
			operation: 'quote',
			prompts: 'best crm\n\n is hubspot worth it ',
			engines: ['chatgpt.web', 'perplexity.api'],
			samples: 3,
			options: { country: 'GB', brands: { brand: [{ brand: 'HubSpot', aliases: '', exclude: '', domains: 'hubspot.com, www.hubspot.com' }] }, tags: 'a, b' },
		},
		{ 'POST /v1/answers/quote': [ok({ answers: 12, max_charge: '0.0612', currency: 'USD', engines: [] })] },
	);
	const [[out]] = await t.run();
	assert.equal(out.json.max_charge, '0.0612');
	assert.deepEqual(t.calls[0].body, {
		prompts: ['best crm', 'is hubspot worth it'],
		engines: ['chatgpt.web', 'perplexity.api'],
		samples: 3,
		country: 'GB',
		tags: ['a', 'b'],
		brands: [{ brand: 'HubSpot', domains: ['hubspot.com', 'www.hubspot.com'] }],
	});
	assert.equal(t.calls[0].credential, 'askCrawlApi');
	assert.equal(t.calls[0].headers['X-Source'], 'n8n');
	assert.equal(t.calls[0].headers['Idempotency-Key'], undefined);
});

test('submit sends the ceiling and a key per execution and item, polls, then returns each finished answer', async () => {
	const t = harness(
		{ resource: 'job', operation: 'create', prompts: ['best crm'], engines: ['perplexity.api'], samples: 2, maxPrice: '0.01', waitMode: 'poll', maxWaitMinutes: 5, output: 'answers', options: { webhookUrl: 'https://hooks.example.com/askcrawl' } },
		{
			'POST /v1/answers': [[202, { code: 'ok', data: { item: job(2) } }]],
			'GET /v1/jobs/job_1': [ok(job(0))],
			'GET /v1/answers': [
				[200, { code: 'ok', data: { items: [{ id: 'a1', status: 'answered' }] }, page: { next_cursor: 'c2' } }],
				[200, { code: 'ok', data: { items: [{ id: 'a2', status: 'failed' }] }, page: { next_cursor: null } }],
			],
		},
	);
	const [out] = await t.run();
	const submit = t.calls[0];
	assert.equal(submit.headers['Idempotency-Key'], 'n8n-exec1-node1-0-0');
	assert.equal(submit.headers['X-Max-Price'], '0.01');
	assert.equal(submit.body.webhook_url, 'https://hooks.example.com/askcrawl');
	assert.equal(submit.body.wait, undefined);
	assert.deepEqual(out.map((each) => [each.json.id, each.json.status, each.pairedItem.item]), [['a1', 'answered', 0], ['a2', 'failed', 0]]);
	assert.equal(t.calls.find((each) => each.key === 'GET /v1/answers' && each.qs.cursor).qs.cursor, 'c2');
});

test('hold the reply: wait is sent, and an unfinished job is returned as the job', async () => {
	const t = harness(
		{ resource: 'job', operation: 'create', prompts: 'q', engines: ['chatgpt.web'], maxPrice: '1', waitMode: 'hold', holdSeconds: 80, output: 'answers', options: {} },
		{ 'POST /v1/answers': [[202, { code: 'ok', data: { item: job(1) } }]] },
	);
	const [[out]] = await t.run();
	assert.equal(t.calls[0].body.wait, 50);
	assert.equal(t.calls[0].timeout, 110_000);
	assert.equal(out.json.id, 'job_1');
	assert.equal(out.json.counts.pending, 1);
});

test('in a loop each run of the node gets its own key; items too', async () => {
	const t = harness(
		{ resource: 'job', operation: 'create', prompts: 'q', engines: ['chatgpt.web'], maxPrice: '1', waitMode: 'none', output: 'job', options: {} },
		{ 'POST /v1/answers': [[202, { code: 'ok', data: { item: job(0) } }]] },
		{ runIndex: 2, items: [{ json: {} }, { json: {} }] },
	);
	await t.run();
	assert.deepEqual(t.calls.map((each) => each.headers['Idempotency-Key']), ['n8n-exec1-node1-2-0', 'n8n-exec1-node1-2-1']);
});

test('a bad ceiling is refused before any request', async () => {
	const t = harness({ resource: 'job', operation: 'create', prompts: 'q', engines: ['chatgpt.web'], maxPrice: '$1', waitMode: 'none', options: {} }, {});
	await assert.rejects(t.run(), /Most You Will Pay must be an amount/);
	assert.equal(t.calls.length, 0);
});

test('API errors carry their code; with Continue On Fail they become error items', async () => {
	const routes = () => ({ 'POST /v1/answers': [[402, { code: 'insufficient_balance', message: 'Top up first', retry: 'no', charged: false }]] });
	const params = { resource: 'job', operation: 'create', prompts: 'q', engines: ['chatgpt.web'], maxPrice: '1', waitMode: 'none', options: {} };
	const failing = harness(params, routes());
	await assert.rejects(failing.run(), (error) => error.name === 'NodeApiError' && /insufficient_balance: Top up first/.test(error.message));
	assert.equal(failing.calls.length, 1);
	const [[out]] = await harness(params, routes(), { continueOnFail: true }).run();
	assert.match(out.json.error, /insufficient_balance/);
});

test('a submission is retried only with its own key, so it is charged once', async () => {
	const t = harness(
		{ resource: 'job', operation: 'create', prompts: 'q', engines: ['chatgpt.web'], maxPrice: '1', waitMode: 'none', output: 'job', options: { idempotencyKey: 'mine-1' } },
		{ 'POST /v1/answers': [[500, { code: 'settlement_unknown', retry: 'same_key', retry_after_seconds: 0, charged: null }], [202, { code: 'ok', data: { item: job(0) } }]] },
	);
	const [[out]] = await t.run();
	assert.equal(out.json.status, 'completed');
	assert.deepEqual(t.calls.map((each) => each.headers['Idempotency-Key']), ['mine-1', 'mine-1']);
});

test('get a job, and poll it until finished', async () => {
	const t = harness({ resource: 'job', operation: 'get', jobId: 'job_1', poll: true, maxWaitMinutes: 1 }, { 'GET /v1/jobs/job_1': [ok(job(1)), ok(job(0))] });
	const [[out]] = await t.run();
	assert.equal(out.json.counts.pending, 0);
	assert.equal(t.calls.length, 2);
});

test('answers: many with a limit, one, and evidence', async () => {
	const pages = () => ({
		'GET /v1/answers': [
			[200, { code: 'ok', data: { items: [{ id: 'a1' }, { id: 'a2' }] }, page: { next_cursor: 'c2' } }],
			[200, { code: 'ok', data: { items: [{ id: 'a3' }] }, page: { next_cursor: null } }],
		],
	});
	const limited = harness({ resource: 'answer', operation: 'getAll', jobId: 'job_1', returnAll: false, limit: 2 }, pages());
	assert.deepEqual((await limited.run())[0].map((each) => each.json.id), ['a1', 'a2']);
	assert.equal(limited.calls.length, 1);
	const all = harness({ resource: 'answer', operation: 'getAll', jobId: 'job_1', returnAll: true }, pages());
	assert.deepEqual((await all.run())[0].map((each) => each.json.id), ['a1', 'a2', 'a3']);
	const evidence = harness({ resource: 'answer', operation: 'evidence', answerId: 'a 1' }, { 'GET /v1/answers/a%201/evidence': [ok({ raw_url: 'https://x' })] });
	assert.equal((await evidence.run())[0][0].json.raw_url, 'https://x');
});

const report = {
	method: { version: '1.1.0' },
	rows: [
		{
			engine: 'chatgpt.web',
			channel_id: 'c1',
			tier: 'basic',
			conditions: { surface: 'web' },
			mention_rate: { value: 0.5 },
			brands: [
				{ brand: 'HubSpot', key: 'hubspot', mention_rate: { value: 0.5 }, first_share: { value: 0.4 } },
				{ brand: 'Zoho', key: 'zoho', mention_rate: { value: 0.6 }, first_share: { value: 0.6 } },
			],
		},
	],
};

test('visibility: one item per platform row', async () => {
	const t = harness(
		{ resource: 'report', operation: 'visibility', jobIds: 'job_1, job_2', brand: 'HubSpot', domains: 'hubspot.com', options: { aliases: 'Hub Spot', engines: 'chatgpt.web', competitors: { competitor: [{ brand: 'Zoho', aliases: '', exclude: '' }] } } },
		{ 'POST /v1/reports/visibility': [ok(report)] },
	);
	const [[out]] = await t.run();
	assert.deepEqual(t.calls[0].body, { job_ids: ['job_1', 'job_2'], brand: 'HubSpot', domains: ['hubspot.com'], aliases: ['Hub Spot'], engines: ['chatgpt.web'], competitors: [{ brand: 'Zoho' }] });
	assert.equal(out.json.method_version, '1.1.0');
	assert.equal(out.json.mention_rate.value, 0.5);
});

test('competitor share: one item per platform and brand', async () => {
	const t = harness(
		{ resource: 'report', operation: 'share', jobIds: 'job_1', brand: 'HubSpot', domains: '', competitors: { competitor: [{ brand: 'Zoho' }] }, options: {} },
		{ 'POST /v1/reports/visibility': [ok(report)] },
	);
	const [out] = await t.run();
	assert.deepEqual(out.map((each) => [each.json.engine, each.json.brand, each.json.first_share.value]), [['chatgpt.web', 'HubSpot', 0.4], ['chatgpt.web', 'Zoho', 0.6]]);
	await assert.rejects(harness({ resource: 'report', operation: 'share', jobIds: 'job_1', brand: 'HubSpot', competitors: {}, options: {} }, {}).run(), /at least one competitor/);
});

test('before and after: two sets of jobs', async () => {
	const t = harness(
		{ resource: 'report', operation: 'compare', before: 'j1', after: 'j2,j3', brand: 'HubSpot', domains: '', options: {} },
		{ 'POST /v1/reports/compare': [ok({ comparable: true, rows: [], mismatches: [] })] },
	);
	await t.run();
	assert.deepEqual(t.calls[0].body, { a: { job_ids: ['j1'] }, b: { job_ids: ['j2', 'j3'] }, brand: 'HubSpot' });
});

test('data endpoints: GET sends the JSON as query, POST as body; the ceiling is optional', async () => {
	const get = harness(
		{ resource: 'data', operation: 'call', endpoint: 'serp.google.search', parameters: '{"query":"best crm"}', options: { maxPrice: '0.01' } },
		{ 'GET /v1/serp/google/search': [[200, { code: 'ok', data: { item: { results: [] } }, warnings: [], meta: {} }]] },
	);
	const [[out]] = await get.run();
	assert.deepEqual(get.calls[0].qs, { query: 'best crm' });
	assert.equal(get.calls[0].headers['X-Max-Price'], '0.01');
	assert.equal(get.calls[0].headers['Idempotency-Key'], 'n8n-exec1-node1-0-0');
	assert.deepEqual(out.json.warnings, []);
	const post = harness(
		{ resource: 'data', operation: 'call', endpoint: 'questions.volume.metrics', parameters: { keywords: ['ai visibility'] }, options: {} },
		{ 'POST /v1/questions/volume/metrics': [[200, { code: 'ok', data: { items: [] }, warnings: [], meta: {} }]] },
	);
	await post.run();
	assert.deepEqual(post.calls[0].body, { keywords: ['ai visibility'] });
	assert.equal(post.calls[0].headers['X-Max-Price'], undefined);
	await assert.rejects(harness({ resource: 'data', operation: 'call', endpoint: 'serp.google.search', parameters: '{bad', options: {} }, {}).run(), /valid JSON/);
});

test('account: balance and limits', async () => {
	const t = harness({ resource: 'account', operation: 'get' }, { 'GET /v1/account': [[200, { code: 'ok', data: { balance: '4.20', held: '0', currency: 'USD' } }]] });
	const [[out]] = await t.run();
	assert.equal(out.json.balance, '4.20');
});
