/*
Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
SPDX-License-Identifier: Apache-2.0
*/

/**
 * Core infrastructure stage and stack for the One Observability Workshop.
 *
 * This module defines the core infrastructure components including VPC setup,
 * networking configuration, and foundational resources needed for the workshop.
 *
 * @packageDocumentation
 */

import { Annotations, RemovalPolicy, Stack, StackProps, Stage } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { Utilities } from '../utils/utilities';
import { IVpc, Vpc } from 'aws-cdk-lib/aws-ec2';
import { WorkshopNetwork } from '../constructs/network';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { WorkshopCloudTrail } from '../constructs/cloudtrail';
import { QueueResources, QueueResourcesProperties } from '../constructs/queue';
import { EventBusResources, EventBusResourcesProperties } from '../constructs/eventbus';
import { CfnDiscovery } from 'aws-cdk-lib/aws-applicationsignals';
import { CloudWatchTransactionSearch, CloudWatchTransactionSearchProperties } from '../constructs/cloudwatch';
import {
    CUSTOM_ENABLE_CLOUDFRONT_LOGS,
    CUSTOM_ENABLE_UDS,
    CUSTOM_ENABLE_DETECTIVE,
    CUSTOM_ENABLE_GUARDDUTY_DETECTOR,
    CUSTOM_ENABLE_KNOWLEDGE_BASE,
    CUSTOM_ENABLE_NETWORKING_TRAIL,
    CUSTOM_ENABLE_SECURITY_HUB,
    CUSTOM_ENABLE_TDIR_ESCALATED_ROLE,
    CUSTOM_ENABLE_TDIR_REMEDIATION,
    CUSTOM_ENABLE_TDIR_REMEDIATION_ENFORCE,
    CUSTOM_ENABLE_WAF,
    CUSTOM_ENABLE_UDS_BEDROCK_AGENTCORE_LOGS,
    CUSTOM_ENABLE_UDS_CLOUDFRONT_LOGS,
    CUSTOM_ENABLE_UDS_CLOUDTRAIL_LOGS,
    CUSTOM_ENABLE_UDS_EKS_LOGS,
    CUSTOM_ENABLE_UDS_GUARDDUTY_FINDINGS,
    CUSTOM_ENABLE_UDS_WAF_LOGS,
    CUSTOM_ENABLE_OMNI_ROLES,
    CUSTOM_ENABLE_OMNI_ONLINE_EVAL_ROLE,
    CUSTOM_ENABLE_PARTICIPANT_ROLES,
    CUSTOM_ENABLE_DEVOPS_AGENT_ROLES,
    CUSTOM_ENABLE_DEVOPS_AGENT_SPACE,
    DEFAULT_RETENTION_DAYS,
} from '../../bin/environment';
import { GlobalWaf, RegionalWaf } from '../constructs/waf';
import { TdirDetective } from '../constructs/tdir-detective';
import { TdirGuardDuty } from '../constructs/tdir-guardduty';
import { TdirSecurityHub } from '../constructs/tdir-security-hub';
import { TdirKnowledgeBase } from '../constructs/tdir-knowledge-base';
import { TdirRemediation } from '../constructs/tdir-remediation';
import { TdirUnifiedDataStore } from '../constructs/tdir-unified-data-store';
import { OmniRoles } from '../constructs/omni-roles';
import { ParticipantRoles } from '../constructs/participant-roles';
import { DevOpsAgentSpace } from '../constructs/devops-agent-space';
import { DevOpsAgentRoles } from '../constructs/devops-agent-roles';
import { createDevOpsAgentSpaceFromPreProvisionedRoles } from '../constructs/devops-agent-space';
import { TdirEscalatedRole } from '../constructs/tdir-escalated-role';

/**
 * Configuration properties for the CoreStage.
 */
export interface CoreStageProperties extends StackProps {
    /** Tags to apply to all resources in the stage */
    tags?: { [key: string]: string };
    /** Whether to create a new VPC (default: true) */
    createVpc?: boolean;
    /** CIDR range for the VPC if creating a new one */
    vpcCidr?: string;
    /** Existing VPC ID to use instead of creating new one */
    vpcId?: string;
    /** Whether to create a CloudTrail trail (default: true) */
    createCloudTrail?: boolean;
    /** Default Retention Period for logs */
    defaultRetentionDays?: RetentionDays;
    /** Queue Resources */
    queueProperties?: QueueResourcesProperties;
    /** EventBus Resources */
    eventBusProperties?: EventBusResourcesProperties;
    /** CloudWatch Resources */
    cloudWatchProperties?: CloudWatchTransactionSearchProperties;
}

/**
 * Core deployment stage containing the foundational infrastructure stack.
 *
 * This stage creates the core infrastructure needed for the One Observability
 * Workshop, including networking components and base resources.
 */
export class CoreStage extends Stage {
    /** The core infrastructure stack */
    public readonly coreStack: CoreStack;

    /**
     * Creates a new CoreStage.
     *
     * @param scope - The parent construct
     * @param id - The stage identifier
     * @param properties - Configuration properties for the stage
     */
    constructor(scope: Construct, id: string, properties: CoreStageProperties) {
        super(scope, id);

        this.coreStack = new CoreStack(this, `Stack`, properties);
        if ((CUSTOM_ENABLE_WAF || CUSTOM_ENABLE_CLOUDFRONT_LOGS) && properties.env?.region != 'us-east-1') {
            const globalStack = new Stack(this, 'GlobalStack', {
                crossRegionReferences: true,
                env: {
                    region: 'us-east-1',
                    account: properties.env?.account,
                },
            });
            if (CUSTOM_ENABLE_WAF) {
                const globalWaf = new GlobalWaf(globalStack, 'GlobalWaf', {
                    logRetention: DEFAULT_RETENTION_DAYS,
                });
                globalWaf.replicateParameterToRegion(this.coreStack);
            }

            if (CUSTOM_ENABLE_CLOUDFRONT_LOGS) {
                /** A log group will be created, but is not associated with the Cloudfront
                 * distribution. This configuration must be done in the console.
                 * https://github.com/aws/aws-cdk/issues/32279
                 */
                new LogGroup(globalStack, 'CloudFrontLogGroup', {
                    retention: properties?.defaultRetentionDays || RetentionDays.ONE_WEEK,
                    removalPolicy: RemovalPolicy.DESTROY,
                });
            }

            // Replicate parameter to deployment region for cross-region access
            if (properties.tags) {
                Utilities.TagConstruct(globalStack, properties.tags);
            }
        }
        if (properties.tags) {
            Utilities.TagConstruct(this.coreStack, properties.tags);
        }
    }
}

/**
 * Core infrastructure stack containing VPC and networking resources.
 *
 * This stack sets up the foundational networking infrastructure for the workshop,
 * either by creating a new VPC or using an existing one.
 */
export class CoreStack extends Stack {
    /** The VPC instance used by the workshop */
    public readonly vpc: IVpc;
    /** Whether the VPC is externally managed (not created by this stack) */
    public readonly externalVpc: boolean;

    /**
     * Creates a new CoreStack.
     *
     * @param scope - The parent construct
     * @param id - The stack identifier
     * @param properties - Configuration properties for the stack
     * @throws Error when neither createVpc nor vpcId is properly specified
     */
    constructor(scope: Construct, id: string, properties: CoreStageProperties) {
        super(scope, id, { ...properties, crossRegionReferences: true });

        /** Add Queue resources */
        new QueueResources(this, 'QueueResources', properties.queueProperties);

        /** Add EventBus resources */
        new EventBusResources(this, 'EventBusResources', properties.eventBusProperties);

        /** Enable CloudWatch Application Signals Discovery */
        new CfnDiscovery(this, 'ApplicationSignals', {});

        /** CloudWatch Transaction Search setup **/
        new CloudWatchTransactionSearch(this, 'CloudWatchTransactionSearch', properties.cloudWatchProperties);

        if (!properties.createVpc || properties.createVpc) {
            // Create a new VPC with workshop networking configuration
            this.externalVpc = false;
            const vpc = new WorkshopNetwork(this, 'vpc', {
                name: 'Workshop',
                cidrRange: properties.vpcCidr || '10.0.0.0/16',
                logRetentionDays: properties.defaultRetentionDays || RetentionDays.ONE_WEEK,
                enableDnsQueryResolverLogs: true,
                enableFlowLogs: true,
            });
            this.vpc = vpc.vpc;
        } else if (properties.vpcId) {
            // Use an existing VPC
            this.vpc = Vpc.fromLookup(this, 'vpc', {
                vpcId: properties.vpcId,
            });
            this.externalVpc = true;
        } else {
            throw new Error('Either createVpc or vpcId must be specified');
        }

        if (properties.createCloudTrail == true) {
            // Create CloudTrail trail
            new WorkshopCloudTrail(this, 'cloudtrail', {
                name: 'workshop-trail',
                includeS3DataEvents: true,
                includeLambdaEvents: true,
                includeNetworkEvents: CUSTOM_ENABLE_NETWORKING_TRAIL,
                enableAnomalyDetection: true,
                logRetentionDays: properties.defaultRetentionDays || RetentionDays.ONE_WEEK,
            });
        }

        if (CUSTOM_ENABLE_WAF) {
            new RegionalWaf(this, 'RegionalWaf', {
                logRetention: DEFAULT_RETENTION_DAYS,
            });
            if (properties.env?.region == 'us-east-1') {
                new GlobalWaf(this, 'GlobalWaf', {
                    logRetention: DEFAULT_RETENTION_DAYS,
                });
            } else {
                Annotations.of(this).addInfo(
                    'Global WAF is not deployed in this region. Deploying to us-east-1 instead.',
                );
            }
        }

        if (CUSTOM_ENABLE_DETECTIVE) {
            new TdirDetective(this, 'Detective');
        }

        if (CUSTOM_ENABLE_GUARDDUTY_DETECTOR) {
            new TdirGuardDuty(this, 'GuardDuty', {
                enableEksProtection: true,
                enableS3Protection: true,
                enableLambdaProtection: true,
                enableRuntimeMonitoring: true,
                findingPublishingFrequency: 'FIFTEEN_MINUTES',
            });
        }

        if (CUSTOM_ENABLE_SECURITY_HUB) {
            new TdirSecurityHub(this, 'SecurityHub', {
                autoEnableControls: true,
                enableDefaultStandards: true,
            });
        }

        if (CUSTOM_ENABLE_KNOWLEDGE_BASE) {
            new TdirKnowledgeBase(this, 'KnowledgeBase', {});
        }

        // Simulated compromise evidence: the role the scenario blames for guardrail
        // disablement and credential exfiltration. Unassumable by construction.
        if (CUSTOM_ENABLE_TDIR_ESCALATED_ROLE) {
            new TdirEscalatedRole(this, 'TdirEscalatedRole');
        }

        if (CUSTOM_ENABLE_TDIR_REMEDIATION) {
            new TdirRemediation(this, 'TdirRemediation', {
                logRetentionDays: properties.defaultRetentionDays || RetentionDays.ONE_WEEK,
                // Off by default: seeded GuardDuty sample findings arrive at severity 8 and
                // would otherwise contain the role the moment the workshop is seeded.
                enforce: CUSTOM_ENABLE_TDIR_REMEDIATION_ENFORCE,
            });
        }

        if (CUSTOM_ENABLE_UDS) {
            new TdirUnifiedDataStore(this, 'UnifiedDataStore', {
                ingestWafLogs: CUSTOM_ENABLE_UDS_WAF_LOGS,
                ingestCloudTrailLogs: CUSTOM_ENABLE_UDS_CLOUDTRAIL_LOGS,
                ingestGuardDutyFindings: CUSTOM_ENABLE_UDS_GUARDDUTY_FINDINGS,
                ingestBedrockAgentCoreLogs: CUSTOM_ENABLE_UDS_BEDROCK_AGENTCORE_LOGS,
                ingestEksLogs: CUSTOM_ENABLE_UDS_EKS_LOGS,
                ingestCloudFrontLogs: CUSTOM_ENABLE_UDS_CLOUDFRONT_LOGS,
                logRetentionDays: properties.defaultRetentionDays || RetentionDays.ONE_WEEK,
            });
        }

        if (CUSTOM_ENABLE_OMNI_ROLES) {
            new OmniRoles(this, 'OmniRoles', {
                createOnlineEvaluationRole: CUSTOM_ENABLE_OMNI_ONLINE_EVAL_ROLE,
            });
        }

        if (CUSTOM_ENABLE_PARTICIPANT_ROLES) {
            new ParticipantRoles(this, 'ParticipantRoles');
        }

        if (CUSTOM_ENABLE_DEVOPS_AGENT_ROLES) {
            new DevOpsAgentRoles(this, 'DevOpsAgentRoles');
        }

        if (CUSTOM_ENABLE_DEVOPS_AGENT_SPACE) {
            createDevOpsAgentSpaceFromPreProvisionedRoles(this, 'DevOpsAgentSpace');
        }
    }
}
