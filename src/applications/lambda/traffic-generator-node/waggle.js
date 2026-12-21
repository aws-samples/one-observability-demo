/*
Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
SPDX-License-Identifier: Apache-2.0
*/

const { SSMClient, GetParameterCommand, PutParameterCommand } = require('@aws-sdk/client-ssm');
const prompts = require('./waggle-prompts.json');

const ssm = new SSMClient({});

const REQUEST_TIMEOUT_MS = 240_000;
const BROWSER_USER_AGENT =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 traffic-generator';

function newUserId() {
    return `user${String(Math.floor(Math.random() * 99_999) + 1).padStart(5, '0')}`;
}

function freshState() {
    return { sessionId: '', userId: newUserId(), turn: 0 };
}

async function getParameter(name) {
    const response = await ssm.send(new GetParameterCommand({ Name: name }));
    return response.Parameter.Value;
}

async function readState(stateParameter, sessionTurns) {
    let state;
    try {
        state = JSON.parse(await getParameter(stateParameter));
    } catch (error) {
        if (error.name !== 'ParameterNotFound')
            console.log(`State unreadable, starting a new conversation: ${error.message}`);
        return freshState();
    }
    if ((state.turn ?? 0) >= sessionTurns) return freshState();
    return { sessionId: state.sessionId ?? '', userId: state.userId ?? newUserId(), turn: state.turn ?? 0 };
}

async function writeState(stateParameter, state) {
    await ssm.send(
        new PutParameterCommand({
            Name: stateParameter,
            Value: JSON.stringify(state),
            Type: 'String',
            Overwrite: true,
        }),
    );
}

/** One chat turn through petsite, the same request the browser makes. Session state persists between invocations. */
async function runWaggleTurn(environment = process.env) {
    const stateParameter = environment.WAGGLE_STATE_PARAMETER_NAME;
    const urlParameter = environment.PETSITE_URL_PARAMETER_NAME;
    const sessionTurns = Number.parseInt(environment.WAGGLE_SESSION_TURNS || '8');
    if (!stateParameter || !urlParameter) {
        throw new Error('WAGGLE_STATE_PARAMETER_NAME and PETSITE_URL_PARAMETER_NAME are required');
    }

    const state = await readState(stateParameter, sessionTurns);
    const agent = prompts.rotation[state.turn % prompts.rotation.length];
    const options = prompts.prompts[agent];
    const message = options[Math.floor(Math.random() * options.length)];
    const siteUrl = await getParameter(urlParameter);
    const baseUrl = siteUrl.replace(/\/+$/, '');
    const turn = state.turn + 1;
    console.log(
        `Waggle turn ${turn}/${sessionTurns} agent=${agent} user=${state.userId} session=${state.sessionId || '(new)'}`,
    );

    const started = Date.now();
    const response = await fetch(`${baseUrl}/Waggle/SendMessage`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: '*/*',
            'User-Agent': BROWSER_USER_AGENT,
            Origin: baseUrl,
            Referer: `${baseUrl}/Waggle?userId=${state.userId}`,
        },
        body: JSON.stringify({ message, userId: state.userId, sessionId: state.sessionId }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const reply = await response.text();
    if (!response.ok) throw new Error(`petsite returned HTTP ${response.status}: ${reply.slice(0, 400)}`);

    const sessionId = response.headers.get('x-session-id') || state.sessionId;
    await writeState(stateParameter, { sessionId, userId: state.userId, turn });
    return {
        statusCode: 200,
        body: {
            agent,
            turn,
            sessionTurns,
            userId: state.userId,
            sessionId,
            seconds: (Date.now() - started) / 1000,
            replyChars: reply.length,
        },
    };
}

module.exports = { runWaggleTurn, readState, newUserId };
