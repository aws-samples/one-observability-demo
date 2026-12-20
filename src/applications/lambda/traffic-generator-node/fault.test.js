const mockSend = jest.fn();
jest.mock('@aws-sdk/client-ecs', () => {
    const command = (name) =>
        jest.fn(function (input) {
            this.name = name;
            this.input = input;
        });
    return {
        ECSClient: jest.fn(() => ({ send: mockSend })),
        DescribeServicesCommand: command('DescribeServices'),
        DescribeTaskDefinitionCommand: command('DescribeTaskDefinition'),
        RegisterTaskDefinitionCommand: command('RegisterTaskDefinition'),
        UpdateServiceCommand: command('UpdateService'),
    };
});

const { switchFault, switchContainer, buildVersion } = require('./fault');

const call = (name) => mockSend.mock.calls.map(([command]) => command).find((command) => command.name === name);

const ATTRS = 'service.name=petsearch-api-java,service.namespace=petadoptions';
const environmentOf = (container) => Object.fromEntries(container.environment.map((item) => [item.name, item.value]));

describe('switchContainer', () => {
    const container = { name: 'container', environment: [{ name: 'OTEL_RESOURCE_ATTRIBUTES', value: ATTRS }] };

    test('inject sets the fault and the version', () => {
        const environment = environmentOf(switchContainer(container, 'inject', 'cpu-regex', 'v1'));
        expect(environment.PETSEARCH_FAULT).toBe('cpu-regex');
        expect(environment.OTEL_RESOURCE_ATTRIBUTES).toBe(`${ATTRS},service.version=v1`);
    });

    test('revert removes the fault and replaces the version', () => {
        const injected = switchContainer(container, 'inject', 'cpu-regex', 'v1');
        const environment = environmentOf(switchContainer(injected, 'revert', 'cpu-regex', 'v2'));
        expect(environment.PETSEARCH_FAULT).toBeUndefined();
        expect(environment.OTEL_RESOURCE_ATTRIBUTES).toBe(`${ATTRS},service.version=v2`);
    });
});

test('buildVersion stamps the minute', () => {
    const now = new Date(Date.UTC(2026, 10, 24, 16, 5));
    expect(buildVersion('inject', 'cpu-regex', now)).toBe('fault-cpu-regex-20261124T1605Z');
    expect(buildVersion('revert', 'cpu-regex', now)).toBe('clean-20261124T1605Z');
});

describe('switchFault', () => {
    const arn = 'arn:aws:ecs:us-east-1:111111111111:task-definition/petsearch:8';

    beforeEach(() => {
        mockSend.mockReset();
        mockSend.mockImplementation(async (command) => {
            switch (command.name) {
                case 'DescribeServices': {
                    return { services: [{ taskDefinition: arn }] };
                }
                case 'DescribeTaskDefinition': {
                    return {
                        taskDefinition: {
                            taskDefinitionArn: arn,
                            revision: 8,
                            status: 'ACTIVE',
                            family: 'petsearch',
                            containerDefinitions: [
                                {
                                    name: 'container',
                                    environment: [{ name: 'OTEL_RESOURCE_ATTRIBUTES', value: ATTRS }],
                                },
                                { name: 'cloudwatch-agent', environment: [{ name: 'CW_CONFIG_CONTENT', value: '{}' }] },
                            ],
                        },
                        tags: [
                            { key: 'aws:cloudformation:stack-name', value: 'x' },
                            { key: 'app', value: 'petsearch' },
                        ],
                    };
                }
                case 'RegisterTaskDefinition': {
                    return { taskDefinition: { taskDefinitionArn: 'arn:new:9' } };
                }
                default: {
                    return {};
                }
            }
        });
    });

    test('registers a copy with the fault and points the service at it', async () => {
        const result = await switchFault({ action: 'inject', cluster: 'c', service: 's', container: 'container' });

        const registered = call('RegisterTaskDefinition').input;
        expect(registered.taskDefinitionArn).toBeUndefined();
        expect(registered.revision).toBeUndefined();
        expect(registered.tags).toEqual([{ key: 'app', value: 'petsearch' }]);
        expect(environmentOf(registered.containerDefinitions[0]).PETSEARCH_FAULT).toBe('cpu-regex');
        expect(environmentOf(registered.containerDefinitions[1])).toEqual({ CW_CONFIG_CONTENT: '{}' });
        expect(call('UpdateService').input).toEqual({ cluster: 'c', service: 's', taskDefinition: 'arn:new:9' });
        expect(result.taskDefinition).toBe('arn:new:9');
    });

    test('rejects an unknown action', async () => {
        await expect(
            switchFault({ action: 'explode', cluster: 'c', service: 's', container: 'container' }),
        ).rejects.toThrow('inject or revert');
    });

    test('rejects a missing container', async () => {
        await expect(switchFault({ action: 'inject', cluster: 'c', service: 's', container: 'nope' })).rejects.toThrow(
            'not found',
        );
    });
});
