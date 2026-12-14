/*
Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
SPDX-License-Identifier: Apache-2.0
*/

const {
    ECSClient,
    DescribeServicesCommand,
    DescribeTaskDefinitionCommand,
    RegisterTaskDefinitionCommand,
    UpdateServiceCommand,
} = require('@aws-sdk/client-ecs');

const ecs = new ECSClient({});

const FAULT_ENV = 'PETSEARCH_FAULT';
const VERSION_KEY = 'service.version';

// describe returns these, register rejects them.
const READ_ONLY_FIELDS = [
    'taskDefinitionArn',
    'revision',
    'status',
    'requiresAttributes',
    'compatibilities',
    'registeredAt',
    'registeredBy',
    'deregisteredAt',
];

function setResourceAttribute(value, key, newValue) {
    const parts = (value || '').split(',').filter((part) => part && !part.startsWith(`${key}=`));
    parts.push(`${key}=${newValue}`);
    return parts.join(',');
}

function switchContainer(container, action, faultName, version) {
    const environment = (container.environment || []).filter((entry) => entry.name !== FAULT_ENV);
    if (action === 'inject') environment.push({ name: FAULT_ENV, value: faultName });
    const attributes = environment.find((entry) => entry.name === 'OTEL_RESOURCE_ATTRIBUTES');
    if (attributes) {
        attributes.value = setResourceAttribute(attributes.value, VERSION_KEY, version);
    } else {
        environment.push({ name: 'OTEL_RESOURCE_ATTRIBUTES', value: `${VERSION_KEY}=${version}` });
    }
    return { ...container, environment };
}

function buildVersion(action, faultName, now) {
    const prefix = action === 'inject' ? `fault-${faultName}` : 'clean';
    const stamp = `${now.toISOString().replaceAll(/[-:]/g, '').slice(0, 13)}Z`;
    return `${prefix}-${stamp}`;
}

/** Switches an ECS service between its clean task definition and the profiles CPU regression. */
async function switchFault({ action, cluster, service, container, faultName = 'cpu-regex' }) {
    if (action !== 'inject' && action !== 'revert') throw new Error(`action must be inject or revert, got ${action}`);
    if (!cluster || !service || !container) throw new Error('cluster, service and container are required');

    const version = buildVersion(action, faultName, new Date());
    const services = await ecs.send(new DescribeServicesCommand({ cluster, services: [service] }));
    const currentArn = services.services[0].taskDefinition;
    const described = await ecs.send(
        new DescribeTaskDefinitionCommand({ taskDefinition: currentArn, include: ['TAGS'] }),
    );
    const taskDefinition = { ...described.taskDefinition };

    if (!taskDefinition.containerDefinitions.some((definition) => definition.name === container)) {
        throw new Error(`container ${container} not found in ${currentArn}`);
    }
    taskDefinition.containerDefinitions = taskDefinition.containerDefinitions.map((definition) =>
        definition.name === container ? switchContainer(definition, action, faultName, version) : definition,
    );
    for (const field of READ_ONLY_FIELDS) delete taskDefinition[field];
    const tags = (described.tags || []).filter((tag) => !tag.key.startsWith('aws:'));
    if (tags.length > 0) taskDefinition.tags = tags;

    const registered = await ecs.send(new RegisterTaskDefinitionCommand(taskDefinition));
    const newArn = registered.taskDefinition.taskDefinitionArn;
    await ecs.send(new UpdateServiceCommand({ cluster, service, taskDefinition: newArn }));
    console.log(`${action}: ${service} ${currentArn} -> ${newArn} (${VERSION_KEY}=${version})`);
    return { action, version, taskDefinition: newArn };
}

module.exports = { switchFault, switchContainer, setResourceAttribute, buildVersion };
