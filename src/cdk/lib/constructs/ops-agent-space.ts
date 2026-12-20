/*
Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
SPDX-License-Identifier: Apache-2.0
*/

/**
 * Pre-provisions the AWS Ops Agent space for the One Observability Workshop.
 *
 * This construct creates the agent space and account association only. It references the
 * IAM roles by ARN — the roles are pre-provisioned separately by OpsAgentRoles, following
 * the same split used by OmniRoles. No `iam:CreateRole` or `iam:AttachRolePolicy` is required
 * at space-creation time.
 *
 * Participants still connect the space to Omni themselves (Settings → Integrations →
 * AWS Ops Agent → Select space), so the hands-on step is preserved.
 *
 * @packageDocumentation
 */

import { RemovalPolicy, Stack } from 'aws-cdk-lib';
import { IRole, Role } from 'aws-cdk-lib/aws-iam';
import { CfnAgentSpace, CfnAssociation } from 'aws-cdk-lib/aws-devopsagent';
import { NagSuppressions } from 'cdk-nag';
import { Construct } from 'constructs';
import { OPS_AGENT_ROLE_NAME, OPS_AGENT_OPERATOR_ROLE_NAME } from './ops-agent-roles';

const SPACE_NAME = 'one-observability-workshop';

/**
 * Properties for OpsAgentSpace.
 *
 * Both roles must be pre-provisioned before this construct is instantiated.
 * Use OpsAgentRoles (or supply your own) and pass the resulting roles here.
 */
export interface OpsAgentSpaceProperties {
    /**
     * The IAM role assumed by the AWS Ops Agent service to monitor this account.
     * Must be pre-provisioned — this construct does not create IAM roles.
     */
    readonly agentRole: IRole;

    /**
     * The operator app role used by participants to sign in to the Ops Agent web app.
     * Must be pre-provisioned — this construct does not create IAM roles.
     */
    readonly operatorRole: IRole;
}

/**
 * Creates the `one-observability-workshop` AWS Ops Agent space and its account association,
 * using pre-provisioned IAM roles supplied via props.
 */
export class OpsAgentSpace extends Construct {
    /** The agent space. Its ID is available as `agentSpace.ref`. */
    public readonly agentSpace: CfnAgentSpace;

    constructor(scope: Construct, id: string, properties: OpsAgentSpaceProperties) {
        super(scope, id);

        // ── Agent space ────────────────────────────────────────────────────────────────
        // Roles are referenced by ARN from props — no IAM writes needed here.
        this.agentSpace = new CfnAgentSpace(this, 'Space', {
            name: SPACE_NAME,
            description:
                'One Observability Workshop — pre-provisioned for Application Observability and Analytics modules',
            operatorApp: {
                iam: {
                    operatorAppRoleArn: properties.operatorRole.roleArn,
                },
            },
        });

        // ── Account association ────────────────────────────────────────────────────────
        // Registers this account as a monitored account so the agent can read its telemetry.
        const association = new CfnAssociation(this, 'AccountAssociation', {
            agentSpaceId: this.agentSpace.ref,
            serviceId: 'aws',
            configuration: {
                aws: {
                    accountId: Stack.of(this).account,
                    accountType: 'monitor',
                    assumableRoleArn: properties.agentRole.roleArn,
                },
            },
        });

        association.addDependency(this.agentSpace);

        // Retain the space on stack delete — the association and space keep references to the
        // monitoring role; removing either while in use breaks investigations. Workshop teardown
        // cleans up explicitly.
        this.agentSpace.applyRemovalPolicy(RemovalPolicy.RETAIN);

        NagSuppressions.addResourceSuppressions(this, [
            {
                id: 'AwsSolutions-IAM4',
                reason: 'No IAM resources are created by this construct — roles are referenced by ARN from OpsAgentRoles',
            },
        ]);
    }
}

/**
 * Convenience factory: looks up the pre-provisioned Ops Agent roles by name and
 * creates the space in one call. Use this when OpsAgentRoles and OpsAgentSpace
 * are both enabled in the same stack.
 */
export function createOpsAgentSpaceFromPreProvisionedRoles(scope: Construct, id: string): OpsAgentSpace {
    const stack = Stack.of(scope);
    const account = stack.account;
    const region = stack.region;

    const agentRole = Role.fromRoleArn(
        scope,
        `${id}AgentRoleLookup`,
        `arn:aws:iam::${account}:role/${OPS_AGENT_ROLE_NAME}`,
    );

    const operatorRole = Role.fromRoleArn(
        scope,
        `${id}OperatorRoleLookup`,
        `arn:aws:iam::${account}:role/${OPS_AGENT_OPERATOR_ROLE_NAME}`,
    );

    void region; // referenced for future cross-region guard if needed

    return new OpsAgentSpace(scope, id, { agentRole, operatorRole });
}
