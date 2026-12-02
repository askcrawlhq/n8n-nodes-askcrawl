import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { jsonParse, NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { ENDPOINTS, ENGINES, JOB_MAX_ANSWERS, WAIT_MAX_SECONDS } from './catalog';
import { askCrawlRequest, itemOf, listAnswers, pollJob } from './transport';

const show = (resource: string, operation: string[]) => ({
	show: { resource: [resource], operation },
});

// Prompts: one per line, or an array from an expression. Lists of IDs, names and domains: commas or lines.
const lines = (value: unknown): string[] =>
	(Array.isArray(value) ? value.map(String) : String(value ?? '').split('\n'))
		.map((each) => each.trim())
		.filter(Boolean);
const list = (value: unknown): string[] =>
	(Array.isArray(value) ? value.map(String) : String(value ?? '').split(/[\n,]/))
		.map((each) => each.trim())
		.filter(Boolean);

const brandFields = (what: string): INodeProperties[] => [
	{
		displayName: 'Name',
		name: 'brand',
		type: 'string',
		default: '',
		description: `The ${what} name`,
	},
	{
		displayName: 'Aliases',
		name: 'aliases',
		type: 'string',
		default: '',
		description: 'Other ways it is written, separated by commas',
	},
	{
		displayName: 'Exclude',
		name: 'exclude',
		type: 'string',
		default: '',
		description: 'Phrases that contain the name but are not the brand, separated by commas',
	},
];

// The job parameters shared by Quote and Submit.
const jobFields = (operation: string[]): INodeProperties[] => [
	{
		displayName: 'Prompts',
		name: 'prompts',
		type: 'string',
		typeOptions: { rows: 4 },
		required: true,
		default: '',
		placeholder: 'best crm for small business',
		description:
			'The questions to ask, one per line (up to 100). An expression can also return an array.',
		displayOptions: show('job', operation),
	},
	{
		displayName: 'Platform Names or IDs',
		name: 'engines',
		type: 'multiOptions',
		required: true,
		default: [],
		options: ENGINES.map((engine) => ({
			name: `${engine.name} (${engine.id}) – $${engine.price}`,
			value: engine.id,
			description: ',. ,.,.',
		})),
		description: `The AI platforms to ask. The price is per answer. Prompts × platforms × samples is at most ${JOB_MAX_ANSWERS}. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.`,
		displayOptions: show('job', operation),
	},
	{
		displayName: 'Samples per Prompt',
		name: 'samples',
		type: 'number',
		typeOptions: { minValue: 1, maxValue: 100 },
		default: 1,
		description:
			'How many times to ask each prompt on each platform. Answers vary, so repeat to measure how often something comes up.',
		displayOptions: show('job', operation),
	},
];

const jobOptions = (operation: string[], extra: INodeProperties[]): INodeProperties => ({
	displayName: 'Options',
	name: 'options',
	type: 'collection',
	placeholder: 'Add Option',
	default: {},
	displayOptions: show('job', operation),
	options: [
		{
			displayName: 'Brands to Track',
			name: 'brands',
			type: 'fixedCollection',
			typeOptions: { multipleValues: true },
			default: {},
			description:
				"Free. Yours and your competitors'. Each answer then lists which of them it mentions, in what order, and whether it cites their domains.",
			options: [
				{
					displayName: 'Brand',
					name: 'brand',
					values: [
						...brandFields('brand'),
						{
							displayName: 'Domains',
							name: 'domains',
							type: 'string',
							default: '',
							description: "Domains that count as this brand's, separated by commas",
						},
					],
				},
			],
		},
		{
			displayName: 'Country',
			name: 'country',
			type: 'string',
			default: '',
			placeholder: 'GB',
			description:
				'Two-letter country code. Only countries every chosen platform supports are accepted.',
		},
		{
			displayName: 'Fallback',
			name: 'fallback',
			type: 'boolean',
			default: true,
			description:
				'Whether a backup route with the same surface and login state may be used when a capture fails. Same price; marked fallback: true.',
		},
		{
			displayName: 'Prompt Set Name',
			name: 'promptSetName',
			type: 'string',
			default: '',
			description:
				'Name the question set. Jobs can be compared only when the version and questions match.',
		},
		{ displayName: 'Prompt Set Version', name: 'promptSetVersion', type: 'string', default: '' },
		{
			displayName: 'Region',
			name: 'region',
			type: 'string',
			default: '',
			description: 'A province or city, where the platform supports it',
		},
		{
			displayName: 'Screenshot',
			name: 'screenshot',
			type: 'boolean',
			default: false,
			description: 'Whether to capture a screenshot. Charged extra, and only when one is captured.',
		},
		{
			displayName: 'Tags',
			name: 'tags',
			type: 'string',
			default: '',
			description: 'Your own labels, separated by commas',
		},
		{
			displayName: 'Thinking',
			name: 'thinking',
			type: 'boolean',
			default: false,
			description: 'Whether to use thinking mode. Charged extra, and only when it was used.',
		},
		{
			displayName: 'Tier',
			name: 'tier',
			type: 'options',
			options: [
				{ name: 'Basic', value: 'basic' },
				{ name: 'Full', value: 'full', description: 'More fields, where the platform offers it' },
			],
			default: 'basic',
		},
		...extra,
	],
});

const reportTarget = (operation: string[]): INodeProperties[] => [
	{
		displayName: 'Job IDs',
		name: 'jobIds',
		type: 'string',
		required: true,
		default: '',
		description: 'Up to 20 job IDs, separated by commas',
		displayOptions: show('report', operation),
	},
	{
		displayName: 'Brand',
		name: 'brand',
		type: 'string',
		default: '',
		placeholder: 'HubSpot',
		description: 'Your brand. Needed for the mention rate.',
		displayOptions: show('report', operation),
	},
	{
		displayName: 'Domains',
		name: 'domains',
		type: 'string',
		default: '',
		placeholder: 'hubspot.com',
		description:
			'Your domains, separated by commas, subdomains included. Needed for the citation rate.',
		displayOptions: show('report', operation),
	},
];

const competitors: INodeProperties = {
	displayName: 'Competitors',
	name: 'competitors',
	type: 'fixedCollection',
	typeOptions: { multipleValues: true },
	default: {},
	description:
		'Each brand gets its mention rate and its share of answers where it is mentioned first',
	options: [{ displayName: 'Competitor', name: 'competitor', values: brandFields('competitor') }],
};

const reportOptions = (operation: string[], extra: INodeProperties[] = []): INodeProperties => ({
	displayName: 'Options',
	name: 'options',
	type: 'collection',
	placeholder: 'Add Option',
	default: {},
	displayOptions: show('report', operation),
	options: [
		{
			displayName: 'Aliases',
			name: 'aliases',
			type: 'string',
			default: '',
			description: 'Other ways your brand is written, separated by commas',
		},
		{
			displayName: 'Only Platforms',
			name: 'engines',
			type: 'string',
			default: '',
			description: 'Only these platform IDs, separated by commas',
		},
		{
			displayName: 'Exclude',
			name: 'exclude',
			type: 'string',
			default: '',
			description:
				'Phrases that contain your brand name but are not the brand, separated by commas',
		},
		...extra,
	],
});

export class AskCrawl implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'AskCrawl',
		name: 'askCrawl',
		icon: { light: 'file:askcrawl.svg', dark: 'file:askcrawl.dark.svg' },
		group: ['transform'],
		version: [1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Collect real answers and sources from ChatGPT, Perplexity, Gemini, AI Overviews and other AI platforms',
		defaults: { name: 'AskCrawl' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: 'askCrawlApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Account', value: 'account' },
					{ name: 'Answer', value: 'answer' },
					{ name: 'Data Endpoint', value: 'data' },
					{ name: 'Job', value: 'job' },
					{ name: 'Report', value: 'report' },
				],
				default: 'job',
			},

			// --- Job ------------------------------------------------------------------------
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['job'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						action: 'Get a job',
						description: 'Progress, amount held and charged. Free.',
					},
					{
						name: 'Quote',
						value: 'quote',
						action: 'Quote a job',
						description: 'The most a job could cost. Free; creates nothing.',
					},
					{
						name: 'Submit',
						value: 'create',
						action: 'Submit a collection job',
						description:
							'Ask the AI platforms. Charged per answer; failed answers are not charged.',
					},
				],
				default: 'create',
			},
			...jobFields(['quote', 'create']),
			{
				displayName: 'Most You Will Pay (USD)',
				name: 'maxPrice',
				type: 'string',
				required: true,
				default: '',
				placeholder: '0.50',
				description:
					'A ceiling in US dollars. If the job could cost more, nothing is submitted or charged. Tip: run Quote first and use its max_charge.',
				displayOptions: show('job', ['create']),
			},
			{
				displayName: 'Wait for Answers',
				name: 'waitMode',
				type: 'options',
				displayOptions: show('job', ['create']),
				options: [
					{
						name: 'Poll Until Finished',
						value: 'poll',
						description: 'Check the job until every answer is in, up to Max Wait',
					},
					{
						name: `Hold the Reply (Up to ${WAIT_MAX_SECONDS} s)`,
						value: 'hold',
						description: 'The API holds its reply until the job ends, for fast platforms',
					},
					{
						name: 'Return at Once',
						value: 'none',
						description: 'Return the job now. Use Get later, or a webhook.',
					},
				],
				default: 'poll',
			},
			{
				displayName: 'Max Wait (Minutes)',
				name: 'maxWaitMinutes',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 1440 },
				default: 10,
				description:
					'Stop checking after this long and return the job as it is. Unfinished answers keep running.',
				displayOptions: { show: { resource: ['job'], operation: ['create'], waitMode: ['poll'] } },
			},
			{
				displayName: 'Hold (Seconds)',
				name: 'holdSeconds',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: WAIT_MAX_SECONDS },
				default: WAIT_MAX_SECONDS,
				displayOptions: { show: { resource: ['job'], operation: ['create'], waitMode: ['hold'] } },
			},
			{
				displayName: 'Output',
				name: 'output',
				type: 'options',
				displayOptions: show('job', ['create']),
				options: [
					{ name: 'Answers', value: 'answers', description: 'One item per finished answer' },
					{
						name: 'Job',
						value: 'job',
						description: 'One item: the job with its counts and charges',
					},
				],
				default: 'answers',
			},
			jobOptions(['quote'], []),
			jobOptions(
				['create'],
				[
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						description:
							'The same key with the same parameters is charged at most once. By default the node uses one per execution, run and item, so Retry On Fail never submits twice.',
					},
					{
						displayName: 'Webhook URL',
						name: 'webhookUrl',
						type: 'string',
						default: '',
						placeholder: 'https://your-n8n.example.com/webhook/askcrawl',
						description:
							'A public https URL that receives a signed job.completed event when the job ends. Free. Use the production URL of an n8n Webhook node.',
					},
				],
			),
			{
				displayName: 'Job ID',
				name: 'jobId',
				type: 'string',
				required: true,
				default: '',
				displayOptions: show('job', ['get']),
			},
			{
				displayName: 'Poll Until Finished',
				name: 'poll',
				type: 'boolean',
				default: false,
				description: 'Whether to keep checking until every answer is in, up to Max Wait',
				displayOptions: show('job', ['get']),
			},
			{
				displayName: 'Max Wait (Minutes)',
				name: 'maxWaitMinutes',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 1440 },
				default: 10,
				displayOptions: { show: { resource: ['job'], operation: ['get'], poll: [true] } },
			},

			// --- Answer ---------------------------------------------------------------------
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['answer'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						action: 'Get an answer',
						description: 'One answer by ID. Free.',
					},
					{
						name: 'Get Evidence',
						value: 'evidence',
						action: 'Get evidence files',
						description:
							'Links to the raw response, page archive and screenshot, valid 15 minutes. Free.',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						action: 'Get many answers',
						description: "A job's answers, one item each. Free.",
					},
				],
				default: 'getAll',
			},
			{
				displayName: 'Job ID',
				name: 'jobId',
				type: 'string',
				required: true,
				default: '',
				displayOptions: show('answer', ['getAll']),
			},
			{
				displayName: 'Return All',
				name: 'returnAll',
				type: 'boolean',
				default: true,
				description: 'Whether to return all results or only up to a given limit',
				displayOptions: show('answer', ['getAll']),
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				typeOptions: { minValue: 1 },
				default: 50,
				description: 'Max number of results to return',
				displayOptions: {
					show: { resource: ['answer'], operation: ['getAll'], returnAll: [false] },
				},
			},
			{
				displayName: 'Answer ID',
				name: 'answerId',
				type: 'string',
				required: true,
				default: '',
				displayOptions: show('answer', ['get', 'evidence']),
			},

			// --- Report ---------------------------------------------------------------------
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['report'] } },
				options: [
					{
						name: 'Before and After',
						value: 'compare',
						action: 'Compare two sets of jobs',
						description: 'Up, down, not clear or not enough data. Free.',
					},
					{
						name: 'Competitor Share',
						value: 'share',
						action: 'Get competitor share',
						description:
							'Mention rate and mentioned-first share per brand, one item per platform and brand. Free.',
					},
					{
						name: 'Visibility',
						value: 'visibility',
						action: 'Get a visibility report',
						description:
							'Mention and citation rates with 95% intervals, one item per platform. Free.',
					},
				],
				default: 'visibility',
			},
			...reportTarget(['visibility', 'share']),
			{ ...competitors, displayOptions: show('report', ['share']) },
			reportOptions(['visibility'], [competitors]),
			reportOptions(['share']),
			{
				displayName: 'Before: Job IDs',
				name: 'before',
				type: 'string',
				required: true,
				default: '',
				description: 'The earlier jobs, separated by commas',
				displayOptions: show('report', ['compare']),
			},
			{
				displayName: 'After: Job IDs',
				name: 'after',
				type: 'string',
				required: true,
				default: '',
				description: 'The later jobs, with the same prompts and conditions, separated by commas',
				displayOptions: show('report', ['compare']),
			},
			{
				displayName: 'Brand',
				name: 'brand',
				type: 'string',
				default: '',
				displayOptions: show('report', ['compare']),
			},
			{
				displayName: 'Domains',
				name: 'domains',
				type: 'string',
				default: '',
				description: 'Your domains, separated by commas',
				displayOptions: show('report', ['compare']),
			},
			reportOptions(['compare']),

			// --- Data endpoint --------------------------------------------------------------
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['data'] } },
				options: [
					{
						name: 'Call',
						value: 'call',
						action: 'Call a data endpoint',
						description:
							'Search results pages, site search, web pages and more. Charged only when data is returned.',
					},
				],
				default: 'call',
			},
			{
				displayName: 'Endpoint Name or ID',
				name: 'endpoint',
				type: 'options',
				required: true,
				default: '',
				options: ENDPOINTS.map((endpoint) => ({
					name: `${endpoint.name} (${endpoint.id})`,
					value: endpoint.id,
					description: `${endpoint.price}${endpoint.chargedWhenEmpty ? ', also when nothing is found' : ''}. ${endpoint.summary.replace(/\.$/, '')}.`,
				})),
				description:
					'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				displayOptions: show('data', ['call']),
			},
			{
				displayName: 'Parameters (JSON)',
				name: 'parameters',
				type: 'json',
				required: true,
				default: '{\n  "query": "best crm for small business"\n}',
				description:
					"The endpoint's parameters. See https://www.askcrawl.com/docs/ for each endpoint.",
				displayOptions: show('data', ['call']),
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: show('data', ['call']),
				options: [
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						description:
							'By default the node uses one per execution, run and item, so Retry On Fail is charged once',
					},
					{
						displayName: 'Most You Will Pay (USD)',
						name: 'maxPrice',
						type: 'string',
						default: '',
						placeholder: '0.01',
						description: 'If the call could cost more, it is refused and nothing runs',
					},
				],
			},

			// --- Account --------------------------------------------------------------------
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['account'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						action: 'Get the account',
						description: 'Balance, key budget and limits. Free.',
					},
				],
				default: 'get',
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const output: INodeExecutionData[] = [];
		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const resource = this.getNodeParameter('resource', itemIndex) as string;
				const operation = this.getNodeParameter('operation', itemIndex) as string;
				const results = await run.call(this, resource, operation, itemIndex);
				for (const json of results) output.push({ json, pairedItem: { item: itemIndex } });
			} catch (error) {
				if (this.continueOnFail()) {
					output.push({
						json: { error: (error as Error).message },
						pairedItem: { item: itemIndex },
					});
					continue;
				}
				// Both constructors hand back an error that is already theirs, unchanged.
				if (error instanceof NodeApiError)
					throw new NodeApiError(this.getNode(), error as unknown as JsonObject, { itemIndex });
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex });
			}
		}
		return [output];
	}
}

// The default idempotency key: one per execution, node, run and item. Retry On Fail repeats the same run, so it never
// charges twice; a loop runs the node again with a new run index, so each pass is its own request.
function defaultKey(this: IExecuteFunctions, itemIndex: number): string {
	const run = Number(this.getWorkflowDataProxy(itemIndex).$runIndex ?? 0);
	return `n8n-${this.getExecutionId()}-${this.getNode().id}-${run}-${itemIndex}`
		.replace(/[^\x21-\x7e]/g, '')
		.slice(0, 255);
}

function jobBody(this: IExecuteFunctions, itemIndex: number): IDataObject {
	const prompts = lines(this.getNodeParameter('prompts', itemIndex));
	const engines = list(this.getNodeParameter('engines', itemIndex));
	if (prompts.length === 0)
		throw new NodeOperationError(this.getNode(), 'Add at least one prompt', { itemIndex });
	if (engines.length === 0)
		throw new NodeOperationError(this.getNode(), 'Choose at least one platform', { itemIndex });
	const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
	const body: IDataObject = {
		prompts,
		engines,
		samples: this.getNodeParameter('samples', itemIndex, 1),
	};
	for (const name of ['country', 'region'] as const)
		if (options[name]) body[name] = String(options[name]).trim();
	if (options.tier) body.tier = options.tier;
	for (const name of ['screenshot', 'thinking', 'fallback'] as const)
		if (typeof options[name] === 'boolean') body[name] = options[name];
	if (options.tags) body.tags = list(options.tags);
	if (options.promptSetName) {
		body.prompt_set = {
			name: options.promptSetName,
			...(options.promptSetVersion ? { version: options.promptSetVersion } : {}),
		};
	}
	const brands =
		((options.brands as IDataObject | undefined)?.brand as IDataObject[] | undefined) ?? [];
	if (brands.length) {
		body.brands = brands.map((each) => ({
			brand: String(each.brand ?? '').trim(),
			...(list(each.aliases).length ? { aliases: list(each.aliases) } : {}),
			...(list(each.exclude).length ? { exclude: list(each.exclude) } : {}),
			...(list(each.domains).length ? { domains: list(each.domains) } : {}),
		}));
	}
	if (options.webhookUrl) body.webhook_url = String(options.webhookUrl).trim();
	return body;
}

function target(this: IExecuteFunctions, itemIndex: number): IDataObject {
	const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
	const body: IDataObject = {};
	const brand = String(this.getNodeParameter('brand', itemIndex, '')).trim();
	if (brand) body.brand = brand;
	const domains = list(this.getNodeParameter('domains', itemIndex, ''));
	if (domains.length) body.domains = domains;
	if (list(options.aliases).length) body.aliases = list(options.aliases);
	if (list(options.exclude).length) body.exclude = list(options.exclude);
	return body;
}

function competitorList(value: unknown): IDataObject[] {
	const rows = ((value as IDataObject | undefined)?.competitor as IDataObject[] | undefined) ?? [];
	return rows
		.filter((each) => String(each.brand ?? '').trim())
		.map((each) => ({
			brand: String(each.brand).trim(),
			...(list(each.aliases).length ? { aliases: list(each.aliases) } : {}),
			...(list(each.exclude).length ? { exclude: list(each.exclude) } : {}),
		}));
}

async function run(
	this: IExecuteFunctions,
	resource: string,
	operation: string,
	itemIndex: number,
): Promise<IDataObject[]> {
	const fail = (message: string) => new NodeOperationError(this.getNode(), message, { itemIndex });

	if (resource === 'account')
		return [
			(await askCrawlRequest.call(this, 'GET', '/v1/account', itemIndex)).data as IDataObject,
		];

	if (resource === 'job' && operation === 'quote') {
		return [
			itemOf(
				await askCrawlRequest.call(this, 'POST', '/v1/answers/quote', itemIndex, {
					body: jobBody.call(this, itemIndex),
				}),
			),
		];
	}

	if (resource === 'job' && operation === 'create') {
		const body = jobBody.call(this, itemIndex);
		const maxPrice = String(this.getNodeParameter('maxPrice', itemIndex)).trim();
		if (!/^\d{1,9}(\.\d{1,6})?$/.test(maxPrice))
			throw fail('Most You Will Pay must be an amount in US dollars, such as 0.50');
		const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
		const waitMode = this.getNodeParameter('waitMode', itemIndex, 'poll') as string;
		const hold =
			waitMode === 'hold'
				? Math.min(
						Math.max(
							Math.round(
								this.getNodeParameter('holdSeconds', itemIndex, WAIT_MAX_SECONDS) as number,
							),
							1,
						),
						WAIT_MAX_SECONDS,
					)
				: 0;
		if (hold) body.wait = hold;
		const key = String(options.idempotencyKey ?? '').trim() || defaultKey.call(this, itemIndex);
		let job = itemOf(
			await askCrawlRequest.call(this, 'POST', '/v1/answers', itemIndex, {
				body,
				headers: { 'Idempotency-Key': key, 'X-Max-Price': maxPrice },
				timeoutSeconds: hold + 60,
			}),
		);
		if (waitMode === 'poll')
			job = await pollJob.call(
				this,
				String(job.id),
				itemIndex,
				this.getNodeParameter('maxWaitMinutes', itemIndex, 10) as number,
				job,
			);
		// Still running: return the job, so the workflow can see it isn't finished (status, counts) and check again later.
		if (
			this.getNodeParameter('output', itemIndex, 'answers') === 'job' ||
			(job.counts as IDataObject).pending !== 0
		)
			return [job];
		return (await listAnswers.call(this, String(job.id), itemIndex)).filter(
			(answer) => answer.status !== 'pending',
		);
	}

	if (resource === 'job' && operation === 'get') {
		const jobId = String(this.getNodeParameter('jobId', itemIndex)).trim();
		if (this.getNodeParameter('poll', itemIndex, false)) {
			return [
				await pollJob.call(
					this,
					jobId,
					itemIndex,
					this.getNodeParameter('maxWaitMinutes', itemIndex, 10) as number,
				),
			];
		}
		return [
			itemOf(
				await askCrawlRequest.call(this, 'GET', `/v1/jobs/${encodeURIComponent(jobId)}`, itemIndex),
			),
		];
	}

	if (resource === 'answer' && operation === 'getAll') {
		const returnAll = this.getNodeParameter('returnAll', itemIndex, true) as boolean;
		const limit = returnAll ? undefined : (this.getNodeParameter('limit', itemIndex, 50) as number);
		return listAnswers.call(
			this,
			String(this.getNodeParameter('jobId', itemIndex)).trim(),
			itemIndex,
			limit,
		);
	}

	if (resource === 'answer' && (operation === 'get' || operation === 'evidence')) {
		const id = encodeURIComponent(String(this.getNodeParameter('answerId', itemIndex)).trim());
		return [
			itemOf(
				await askCrawlRequest.call(
					this,
					'GET',
					`/v1/answers/${id}${operation === 'evidence' ? '/evidence' : ''}`,
					itemIndex,
				),
			),
		];
	}

	if (resource === 'report' && (operation === 'visibility' || operation === 'share')) {
		const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
		const body: IDataObject = {
			job_ids: list(this.getNodeParameter('jobIds', itemIndex)),
			...target.call(this, itemIndex),
		};
		if (list(options.engines).length) body.engines = list(options.engines);
		const rivals = competitorList(
			operation === 'share'
				? this.getNodeParameter('competitors', itemIndex, {})
				: options.competitors,
		);
		if (rivals.length) body.competitors = rivals;
		if (operation === 'share' && !rivals.length) throw fail('Add at least one competitor');
		if (!body.brand && !body.domains && !rivals.length)
			throw fail('Give a brand, domains or competitors to measure');
		const report = itemOf(
			await askCrawlRequest.call(this, 'POST', '/v1/reports/visibility', itemIndex, { body }),
		);
		const method = report.method as IDataObject;
		const rows = report.rows as IDataObject[];
		if (operation === 'visibility')
			return rows.map((row) => ({ ...row, method_version: method.version }));
		return rows.flatMap((row) => {
			const { brands, ...group } = row;
			return ((brands as IDataObject[] | null) ?? []).map((share) => ({
				engine: group.engine,
				channel_id: group.channel_id,
				tier: group.tier,
				conditions: group.conditions,
				...share,
				method_version: method.version,
			}));
		});
	}

	if (resource === 'report' && operation === 'compare') {
		const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
		const side = (name: string): IDataObject => ({
			job_ids: list(this.getNodeParameter(name, itemIndex)),
			...(list(options.engines).length ? { engines: list(options.engines) } : {}),
		});
		const body: IDataObject = {
			a: side('before'),
			b: side('after'),
			...target.call(this, itemIndex),
		};
		if (!body.brand && !body.domains) throw fail('Give a brand or domains to compare');
		return [
			itemOf(await askCrawlRequest.call(this, 'POST', '/v1/reports/compare', itemIndex, { body })),
		];
	}

	if (resource === 'data' && operation === 'call') {
		const id = this.getNodeParameter('endpoint', itemIndex) as string;
		const endpoint = ENDPOINTS.find((each) => each.id === id);
		if (!endpoint) throw fail(`Unknown endpoint: ${id}`);
		const raw = this.getNodeParameter('parameters', itemIndex, '{}');
		const parameters = (
			typeof raw === 'string'
				? jsonParse<IDataObject>(raw || '{}', { errorMessage: 'Parameters must be valid JSON' })
				: raw
		) as IDataObject;
		const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
		const headers: Record<string, string> = {
			'Idempotency-Key':
				String(options.idempotencyKey ?? '').trim() || defaultKey.call(this, itemIndex),
		};
		if (options.maxPrice) headers['X-Max-Price'] = String(options.maxPrice).trim();
		return [
			await askCrawlRequest.call(this, endpoint.method, endpoint.path, itemIndex, {
				headers,
				...(endpoint.method === 'GET' ? { qs: parameters } : { body: parameters }),
			}),
		];
	}

	throw fail(`Unsupported operation: ${resource} ${operation}`);
}
