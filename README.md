# n8n-nodes-askcrawl

An [n8n](https://n8n.io) community node for [AskCrawl](https://www.askcrawl.com): ask ChatGPT, Perplexity, Gemini, Google AI Overviews and AI Mode, Copilot, DeepSeek, Doubao and other AI platforms your questions, as many times as you need, and get back the answer text, the sources and the capture conditions. Then measure how often your brand is mentioned and your site is cited, compare with competitors, and track changes over time, all inside a workflow.

[Installation](#installation) · [Credentials](#credentials) · [Operations](#operations) · [Waiting for answers](#waiting-for-answers) · [Webhooks](#webhooks) · [Cost](#cost) · [Example workflow](#example-workflow)

## Installation

Follow the [n8n guide to installing community nodes](https://docs.n8n.io/integrations/community-nodes/installation/):

1. In n8n, open **Settings → Community Nodes** and select **Install**.
2. Enter `n8n-nodes-askcrawl` and install.

On a self-hosted instance without the UI option, install the package in your n8n custom nodes folder (`npm install n8n-nodes-askcrawl` in `~/.n8n/nodes`) and restart n8n.

## Credentials

1. Create an API key in the [AskCrawl console](https://www.askcrawl.com/console/keys/). Keys start with `ac_`.
2. In n8n, create an **AskCrawl API** credential and paste the key.
3. n8n tests it by reading your balance (`GET /v1/account`), which is free.

The key is sent as `Authorization: Bearer <key>`. Every request from this node also carries `X-Source: n8n`, so you can see its usage separately in the AskCrawl console.

## Operations

| Resource | Operation | API | Cost |
|---|---|---|---|
| Job | **Quote** | `POST /v1/answers/quote` | Free; creates nothing |
| Job | **Submit** | `POST /v1/answers` | Per answer (see [Cost](#cost)) |
| Job | **Get** | `GET /v1/jobs/{id}` | Free |
| Answer | **Get Many** | `GET /v1/answers?job_id=` | Free |
| Answer | **Get** | `GET /v1/answers/{id}` | Free |
| Answer | **Get Evidence** | `GET /v1/answers/{id}/evidence` | Free |
| Report | **Visibility** | `POST /v1/reports/visibility` | Free |
| Report | **Competitor Share** | `POST /v1/reports/visibility` with competitors | Free |
| Report | **Before and After** | `POST /v1/reports/compare` | Free |
| Data Endpoint | **Call** | Any of the 24 data endpoints | Per call, only when data is returned (a few endpoints say otherwise in their description) |
| Account | **Get** | `GET /v1/account` | Free |

The platform list in **Submit** and **Quote** shows every open platform with its price per answer. The full catalog, with supported countries and fields, is at [askcrawl.com/engines](https://www.askcrawl.com/engines/).

### Job → Quote

See the most a job could cost before you run it.

- **Prompts**: one per line, or an expression that returns an array
- **Platforms**: for example ChatGPT (`chatgpt.web`) and Perplexity API (`perplexity.api`)
- **Samples per Prompt**: answers vary between asks, so repeat each prompt to measure how often something comes up

Output: the number of answers, `max_charge` (the most the job could cost, in US dollars) and the price per answer on each platform.

### Job → Submit

The same fields as Quote, plus:

- **Most You Will Pay (USD)** (required): a ceiling. If the job could cost more, nothing is submitted and nothing is charged. Put a Quote node before it and use `{{ $json.max_charge }}`.
- **Wait for Answers**: see [Waiting for answers](#waiting-for-answers).
- **Output**: *Answers* (one item per finished answer, the default) or *Job* (one item with status, counts and charges). If answers are still pending when the wait ends, the node returns the job either way, so the workflow can tell it isn't finished.
- **Options**: country, region, tier, screenshot, thinking mode, fallback, tags, prompt set, **Brands to Track** (free: each answer then lists which of your brands it mentions, in what order, and whether it cites their domains), **Webhook URL**, and **Idempotency Key**.

The node sends an `Idempotency-Key` with every submission, by default one per execution, node, run and item. If n8n retries the node (Retry On Fail), the API returns the same job instead of creating a second one, so you are never charged twice; each pass of a loop is a new request.

Each answer item looks like this (shortened):

```json
{
  "id": "…",
  "job_id": "…",
  "engine": "perplexity.api",
  "prompt": "What is the best CRM software for small businesses?",
  "sample": { "index": 1, "of": 1 },
  "status": "answered",
  "search_triggered": true,
  "text": "**HubSpot CRM is the best default choice for most small businesses** because …",
  "citations": [
    { "position": 1, "url": "https://www.pcmag.com/picks/the-best-small-business-crm-software", "domain": "pcmag.com", "title": "The Best Small Business CRM Software We've Tested for 2026", "cited": null }
  ],
  "conditions": { "surface": "api", "login": null, "requested": { "country": "US", "region": null }, "actual": { "country": null, "region": null } }
}
```

`status` is `answered`, `no_answer`, `refused` or `failed`. `cited` is `true` when the source was used in the answer, `false` when it was only found while searching, and `null` when the platform doesn't show the difference. Field reference: [API docs](https://www.askcrawl.com/docs/).

### Job → Get

Progress, amount held and amount charged. Turn on **Poll Until Finished** to keep checking until every answer is in, up to **Max Wait (Minutes)**.

### Answer → Get Many, Get, Get Evidence

- **Get Many**: all answers of a job, one item each (or up to **Limit**). Finished answers are available while the job is still running.
- **Get**: one answer by ID.
- **Get Evidence**: download links for the raw response, page archive and screenshot. The links last 15 minutes; ask again for fresh ones.

### Report → Visibility

Mention rate and citation rate with 95% intervals, one item per platform (and set of capture conditions).

- **Job IDs**: up to 20, separated by commas
- **Brand**: needed for the mention rate. **Domains**: needed for the citation rate
- **Options**: aliases, excluded phrases, competitors, only some platforms

Each rate has `value`, `low`, `high`, `sample_size` and `enough`. `enough: false` means there isn't enough data for a conclusion. A rate that wasn't measured is `null`, never 0%. The method is public: [ai-visibility-stats](https://github.com/askcrawlhq/ai-visibility-stats).

### Report → Competitor Share

Give your brand and at least one competitor. You get one item per platform and brand, with the brand's `mention_rate` and `first_share` (the share of answers mentioning any of these brands where this one comes first).

### Report → Before and After

Compare earlier jobs with later ones run with the same prompts and conditions. Each metric gets a difference, an interval and a verdict: `up`, `down`, `not_clear`, `not_enough` or `single_prompt`.

### Data Endpoint → Call

One operation for the 24 data endpoints: search results pages (Google, Bing, Baidu, Naver, Yahoo, Brave), site search, Reddit, YouTube, Amazon and Walmart products, web pages to markdown, screenshots, keyword suggestions and volumes. Choose the endpoint, then give its parameters as JSON:

```json
{ "query": "best crm for small business" }
```

The endpoint list shows each price. Parameters per endpoint are in the [API docs](https://www.askcrawl.com/docs/). Optional: **Most You Will Pay** and **Idempotency Key**.

## Waiting for answers

Platforms take from a few seconds to several minutes. **Submit** offers three ways to wait:

| Wait for Answers | What happens | Use it when |
|---|---|---|
| **Poll Until Finished** (default) | The node checks the job, waiting as long as the API suggests between checks, until every answer is in or **Max Wait** passes | Most workflows |
| **Hold the Reply (up to 50 s)** | The API holds its reply until the job ends, up to 50 seconds | Fast platforms such as `perplexity.api`, `claude.api`, `deepseek.api` (marked in the platform list) |
| **Return at Once** | The node returns the job right away | Long jobs: use a webhook, or **Job → Get** later |

Checking a job is free, so polling costs nothing extra. For long jobs, a webhook avoids keeping an execution open.

## Webhooks

Put a public `https` URL in **Options → Webhook URL** and AskCrawl POSTs a signed `job.completed` event to it when the job ends. The event carries the job (status, counts, amount charged) and links, not the answers.

1. Create a second workflow that starts with a **Webhook** node: method `POST`, **Respond** *Immediately*. Under **Options**, turn on **Raw Body** (the signature covers the body exactly as sent).
2. Activate it and copy its **Production URL** into **Webhook URL** in the Submit node. The URL must be public `https` on port 443; on a self-hosted n8n, that means your public domain, not `localhost`.
3. After the Webhook node, add an **AskCrawl → Answer → Get Many** node with **Job ID** set to `{{ $json.data.job.id }}` (after the check below).

Deliveries are retried until a 2xx reply, up to 6 attempts in about 23 hours, so the same event can arrive twice: use `id` to skip repeats.

**Check the signature** with a **Code** node (Run Once for All Items) right after the Webhook node. Create the signing secret in AskCrawl under [Console → Settings](https://www.askcrawl.com/console/settings/). Below it is read from an n8n variable (`$vars`); without variables, paste it into the code instead. On self-hosted n8n, allow the crypto module with `NODE_FUNCTION_ALLOW_BUILTIN=crypto`.

```js
const crypto = require('crypto');
const secret = $vars.ASKCRAWL_WEBHOOK_SECRET; // whsec_…
const headers = $input.first().json.headers;
const raw = await this.helpers.getBinaryDataBuffer(0, 'data');

const id = headers['webhook-id'];
const timestamp = headers['webhook-timestamp'];
const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
const expected = 'v1,' + crypto.createHmac('sha256', key).update(`${id}.${timestamp}.`).update(raw).digest('base64');
const valid = (headers['webhook-signature'] || '').split(' ').some(
	(signature) => signature.length === expected.length && crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected)),
);
if (!valid || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) throw new Error('Not a valid AskCrawl webhook');

return [{ json: JSON.parse(raw.toString('utf8')) }];
```

The signature follows [Standard Webhooks](https://www.standardwebhooks.com/): `webhook-signature` is `v1,` plus the base64 HMAC-SHA256 of `id.timestamp.body`, keyed with the base64-decoded part of the secret after `whsec_`.

## Cost

AskCrawl is pay as you go from a prepaid balance, with no subscription. Prices: [askcrawl.com/pricing](https://www.askcrawl.com/pricing/).

- **Free:** quotes, checking jobs, reading answers and evidence, reports, the account, brand tracking and webhooks.
- **Submit** holds the most the job can cost when it starts, then settles each answer on its own: `answered`, `no_answer` and `refused` are charged; **`failed` answers are not charged** and their hold is released. Screenshots and thinking mode are charged extra only when a screenshot is captured or thinking was used.
- **Data endpoints** are charged per call, and only when data is returned, except for the few endpoints whose description says they also charge when nothing is found.
- **Error responses are never charged.** The one exception, `settlement_unknown`, means "send the same request again"; the node does that with the same idempotency key, so it is charged at most once.
- **Most You Will Pay** is a hard ceiling: if a request could cost more, it is refused and nothing runs.

## Example workflow

Weekly brand check:

1. **Schedule Trigger**: every Monday.
2. **AskCrawl → Job → Quote**: prompts such as `best crm for small business`, platforms `chatgpt.web`, `perplexity.web`, `google.ai_overview`, 5 samples.
3. **AskCrawl → Job → Submit**: same fields, **Most You Will Pay** `{{ $json.max_charge }}`, **Output** *Job*, **Wait for Answers** *Poll Until Finished*.
4. **AskCrawl → Report → Competitor Share**: **Job IDs** `{{ $json.id }}`, your brand and competitors.
5. **Google Sheets** or **Slack**: append one row per platform and brand.

## Resources

- [AskCrawl API docs](https://www.askcrawl.com/docs/) and [OpenAPI spec](https://www.askcrawl.com/openapi.json)
- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- Questions: support@askcrawl.com

## Development

```bash
npm ci
npm run lint
npm test        # builds, then runs offline tests with a fake HTTP layer; no API calls
npm run dev     # starts n8n with this node loaded
```

Releases are published from GitHub Actions with npm provenance (`.github/workflows/publish.yml`): run `npm run release` to bump the version and push a tag.

## License

[MIT](LICENSE) © Aurevant LLC
