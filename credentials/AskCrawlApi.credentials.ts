import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class AskCrawlApi implements ICredentialType {
	name = 'askCrawlApi';

	displayName = 'AskCrawl API';

	icon: Icon = { light: 'file:../icons/askcrawl.svg', dark: 'file:../icons/askcrawl.dark.svg' };

	documentationUrl =
		'https://github.com/askcrawlhq/n8n-nodes-askcrawl?tab=readme-ov-file#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			description:
				'An AskCrawl API key (starts with ac_). Create one at https://www.askcrawl.com/console/keys/.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	// Free: reads the balance and limits of the key, nothing is charged.
	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.askcrawl.com',
			url: '/v1/account',
		},
	};
}
