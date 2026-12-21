const mockSend = jest.fn();
jest.mock('@aws-sdk/client-ssm', () => {
    const command = (name) =>
        jest.fn(function (input) {
            this.name = name;
            this.input = input;
        });
    return {
        SSMClient: jest.fn(() => ({ send: mockSend })),
        GetParameterCommand: command('GetParameter'),
        PutParameterCommand: command('PutParameter'),
    };
});

const { runWaggleTurn } = require('./waggle');
const prompts = require('./waggle-prompts.json');

const environment = {
    WAGGLE_STATE_PARAMETER_NAME: '/petstore/waggle-traffic-state',
    PETSITE_URL_PARAMETER_NAME: '/petstore/petsiteurl',
    WAGGLE_SESSION_TURNS: '8',
};

function mockSsm(state) {
    mockSend.mockImplementation(async (command) => {
        if (command.name === 'GetParameter' && command.input.Name === environment.PETSITE_URL_PARAMETER_NAME) {
            return { Parameter: { Value: 'https://petsite.example/' } };
        }
        if (command.name === 'GetParameter') {
            if (!state) throw Object.assign(new Error('missing'), { name: 'ParameterNotFound' });
            return { Parameter: { Value: JSON.stringify(state) } };
        }
        return {};
    });
}

const puts = () => mockSend.mock.calls.map(([c]) => c).filter((c) => c.name === 'PutParameter');

beforeEach(() => {
    mockSend.mockReset();
    globalThis.fetch = jest.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => 'hello',
        headers: { get: (name) => (name === 'x-session-id' ? 'session-1' : undefined) },
    }));
});

test('starts a conversation on the first agent when there is no state', async () => {
    mockSsm();
    const result = await runWaggleTurn(environment);

    expect(result.body).toMatchObject({ agent: 'nutrition', turn: 1, sessionId: 'session-1' });
    const [url, init] = globalThis.fetch.mock.calls[0];
    expect(url).toBe('https://petsite.example/Waggle/SendMessage');
    expect(JSON.parse(init.body).sessionId).toBe('');
    expect(prompts.prompts.nutrition).toContain(JSON.parse(init.body).message);
    expect(JSON.parse(puts()[0].input.Value)).toMatchObject({ sessionId: 'session-1', turn: 1 });
});

test('continues the session and rotates to the next agent', async () => {
    mockSsm({ sessionId: 'session-1', userId: 'user00042', turn: 1 });
    const result = await runWaggleTurn(environment);

    expect(result.body).toMatchObject({ agent: 'ordering', turn: 2, userId: 'user00042' });
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body)).toMatchObject({
        sessionId: 'session-1',
        userId: 'user00042',
    });
});

test('starts a new conversation after the last turn', async () => {
    mockSsm({ sessionId: 'old', userId: 'user00042', turn: 8 });
    const result = await runWaggleTurn(environment);

    expect(result.body).toMatchObject({ agent: 'nutrition', turn: 1 });
    expect(JSON.parse(globalThis.fetch.mock.calls[0][1].body).sessionId).toBe('');
});

test('fails without advancing the turn when petsite errors', async () => {
    mockSsm({ sessionId: 'session-1', userId: 'user00042', turn: 1 });
    globalThis.fetch = jest.fn(async () => ({
        ok: false,
        status: 502,
        text: async () => 'bad gateway',
        headers: { get: () => {} },
    }));

    await expect(runWaggleTurn(environment)).rejects.toThrow('HTTP 502');
    expect(puts()).toHaveLength(0);
});
