/*
Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
SPDX-License-Identifier: Apache-2.0
*/

/**
 * Amazon EKS cluster construct for the One Observability Workshop.
 *
 * Creates a managed Kubernetes cluster with comprehensive observability addons:
 *
 * - **Amazon CloudWatch Observability** addon for Container Insights with enhanced observability
 * - **CloudWatch Agent** with Application Signals service name mapping
 * - **Network Flow Monitor** agent for VPC traffic visibility
 * - **AWS GuardDuty** EKS Runtime Monitoring addon (optional)
 * - **ALB Ingress Controller** for Kubernetes ingress resources
 * - **EKS Pod Identity** for fine-grained IAM permissions
 *
 * The cluster enables all control plane logging types (api, audit, authenticator,
 * controllerManager, scheduler) for full Kubernetes audit trail visibility.
 *
 * > **Demo consideration**: Worker nodes use `m5.xlarge` instances by default to support
 * > the full workshop workload. The cluster uses API_AND_CONFIG_MAP authentication mode
 * > for flexible access management during the workshop.
 *
 * @packageDocumentation
 */
import { Construct } from 'constructs';
import { CfnOutput, Fn, Stack } from 'aws-cdk-lib';
import {
    InstanceClass,
    InstanceSize,
    InstanceType,
    ISecurityGroup,
    SecurityGroup,
    SubnetType,
    IVpc,
} from 'aws-cdk-lib/aws-ec2';
import {
    Cluster,
    ICluster,
    AuthenticationMode,
    KubernetesVersion,
    ClusterLoggingTypes,
    Addon,
    CfnAddon,
    NodegroupAmiType,
    AlbControllerVersion,
    CfnNodegroup,
    AccessEntry,
    AccessPolicy,
    AccessEntryType,
    AccessScopeType,
} from 'aws-cdk-lib/aws-eks';
import { KubectlV33Layer } from '@aws-cdk/lambda-layer-kubectl-v33';
import { ManagedPolicy, Role, ServicePrincipal, OpenIdConnectProvider, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { AwsCustomResource, AwsCustomResourcePolicy, PhysicalResourceId } from 'aws-cdk-lib/custom-resources';
import { NagSuppressions } from 'cdk-nag';
import {
    EKS_CLUSTER_ARN_EXPORT_NAME,
    EKS_CLUSTER_NAME_EXPORT_NAME,
    EKS_SECURITY_GROUP_ID_EXPORT_NAME,
    EKS_KUBECTL_ROLE_ARN_EXPORT_NAME,
    EKS_OPEN_ID_CONNECT_PROVIDER_ARN_EXPORT_NAME,
    EKS_KUBECTL_SECURITY_GROUP_ID_EXPORT_NAME,
    EKS_KUBECTL_LAMBDA_ROLE_ARN_EXPORT_NAME,
} from '../../bin/constants';
import {
    CUSTOM_ENABLE_GUARDDUTY_EKS_ADDON,
    CUSTOM_ENABLE_PARTICIPANT_ROLES,
    CUSTOM_ENABLE_ZEUS,
    EKS_CLUSTER_ACCESS_ROLE_NAME,
    TAGS,
} from '../../bin/environment';

/** Properties for the EKS cluster construct. */
export interface EksProperties {
    /** VPC for the EKS cluster */
    vpc: IVpc;
    /** Number of EC2 worker nodes (default: 2) */
    eksEc2Capacity?: number;
    /** EC2 instance type for worker nodes (default: t3.large) */
    eksEc2InstanceType?: string;
}

/** EKS cluster with managed node groups, ALB controller, Container Insights, and EKS Pod Identity agent. */
export class WorkshopEks extends Construct {
    public readonly cluster: Cluster;

    constructor(scope: Construct, id: string, properties: EksProperties) {
        super(scope, id);

        this.cluster = new Cluster(this, 'Cluster', {
            vpc: properties.vpc,
            authenticationMode: AuthenticationMode.API_AND_CONFIG_MAP,
            version: KubernetesVersion.V1_33,
            kubectlLayer: new KubectlV33Layer(this, 'kubectl'),
            defaultCapacity: properties.eksEc2Capacity || 2,
            defaultCapacityInstance: properties.eksEc2InstanceType
                ? new InstanceType(properties.eksEc2InstanceType)
                : InstanceType.of(InstanceClass.T3, InstanceSize.LARGE),
            clusterLogging: [
                ClusterLoggingTypes.API,
                ClusterLoggingTypes.AUDIT,
                ClusterLoggingTypes.AUTHENTICATOR,
                ClusterLoggingTypes.CONTROLLER_MANAGER,
                ClusterLoggingTypes.SCHEDULER,
            ],
            albController: {
                version: AlbControllerVersion.V2_8_2,
            },
            vpcSubnets: [
                {
                    subnetType: SubnetType.PRIVATE_WITH_EGRESS,
                },
            ],
            clusterName: `${id}-cluster`,
            // The cluster is a custom resource, so the Tags aspect never reaches the actual
            // EKS cluster; pass them explicitly so SpringClean sees the exemption tags.
            tags: TAGS,
        });

        if (EKS_CLUSTER_ACCESS_ROLE_NAME) {
            const role = Role.fromRoleName(this, 'AdminRole', EKS_CLUSTER_ACCESS_ROLE_NAME);
            new AccessEntry(this, 'AdminAccessEntry', {
                cluster: this.cluster,
                principal: role.roleArn,
                accessEntryType: AccessEntryType.STANDARD,
                accessPolicies: [
                    AccessPolicy.fromAccessPolicyName('AmazonEKSClusterAdminPolicy', {
                        accessScopeType: AccessScopeType.CLUSTER,
                    }),
                ],
            });
        }

        this.setupAddons();
        this.tagNodegroupAutoScalingGroup();
        this.setupSuppressions();
        this.createExports();
    }

    private setupAddons(): void {
        const cfnNodeGroup = this.cluster.defaultNodegroup?.node.defaultChild as CfnNodegroup;
        cfnNodeGroup.addPropertyOverride('AmiType', NodegroupAmiType.AL2023_X86_64_STANDARD);
        cfnNodeGroup.addPropertyOverride('NodeRepairConfig', { Enabled: true });

        new Addon(this, 'coreDNSAddon', {
            cluster: this.cluster,
            addonName: 'coredns',
            preserveOnDelete: false,
        });

        new Addon(this, 'nodeMonitoringAgentAddon', {
            cluster: this.cluster,
            addonName: 'eks-node-monitoring-agent',
            preserveOnDelete: false,
        });

        new Addon(this, 'podIdentityAgentAddon', {
            cluster: this.cluster,
            addonName: 'eks-pod-identity-agent',
            preserveOnDelete: false,
        });

        if (CUSTOM_ENABLE_GUARDDUTY_EKS_ADDON) {
            new Addon(this, 'guardDutyAddon', {
                cluster: this.cluster,
                addonName: 'aws-guardduty-agent',
                preserveOnDelete: false,
            });
        }

        // EBS CSI driver for the Keycloak IdP used by the Managed Grafana SAML module. keycloak-setup.sh used to
        // create this add-on and its IRSA role with eksctl, which the hardened participant policy cannot do
        // (no iam:CreateRole). Installed here with Pod Identity; the script skips both steps when it finds it.
        if (CUSTOM_ENABLE_PARTICIPANT_ROLES) {
            const ebsCsiRole = new Role(this, 'EbsCsiDriverRole', {
                description: 'Allows the EBS CSI driver controller to manage EBS volumes for the PetsiteEKS cluster',
                managedPolicies: [ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonEBSCSIDriverPolicy')],
                assumedBy: new ServicePrincipal('pods.eks.amazonaws.com').withSessionTags(),
            });

            const ebsCsiAddon = new Addon(this, 'ebsCsiDriverAddon', {
                cluster: this.cluster,
                addonName: 'aws-ebs-csi-driver',
                preserveOnDelete: false,
            });

            (ebsCsiAddon.node.defaultChild as CfnAddon).addPropertyOverride('PodIdentityAssociations', [
                {
                    ServiceAccount: 'ebs-csi-controller-sa',
                    RoleArn: ebsCsiRole.roleArn,
                },
            ]);
        }

        const iamRoleCloudwatchAddon = new Role(this, 'CloudwatchAddonRole', {
            description: 'Allows pods running in Amazon EKS cluster to access AWS resources.',
            managedPolicies: [
                ManagedPolicy.fromAwsManagedPolicyName('AmazonEKSClusterPolicy'),
                ManagedPolicy.fromAwsManagedPolicyName('CloudWatchAgentServerPolicy'),
            ],
            assumedBy: new ServicePrincipal('pods.eks.amazonaws.com').withSessionTags(),
        });

        const cloudwatchAddon = new Addon(this, 'cloudwatchObservabilityAddon', {
            cluster: this.cluster,
            addonName: 'amazon-cloudwatch-observability',
            addonVersion: 'v6.6.0-eksbuild.1',
            preserveOnDelete: false,
        });

        const cfnCloudWatchAddon = cloudwatchAddon.node.defaultChild as CfnAddon;
        cfnCloudWatchAddon.addPropertyOverride('PodIdentityAssociations', [
            {
                ServiceAccount: 'cloudwatch-agent',
                RoleArn: iamRoleCloudwatchAddon.roleArn,
            },
        ]);

        // Custom CloudWatch agent configuration for Application Signals service name mapping
        // Note: When providing ConfigurationValues, we must include the full config structure
        // as it replaces (not merges with) the default configuration
        const cloudwatchConfig: Record<string, unknown> = {
            otelContainerInsights: { enabled: true },
            agent: {
                config: {
                    logs: {
                        metrics_collected: {
                            application_signals: {
                                hosted_in: this.cluster.clusterName,
                                rules: [
                                    {
                                        selectors: [{ dimension: 'RemoteService', match: '*petfood-rs*' }],
                                        replacements: [
                                            { target_dimension: 'RemoteService', value: 'petfood-api-rs' },
                                            { target_dimension: 'RemoteEnvironment', value: 'ecs:PetsiteECS-cluster' },
                                        ],
                                        action: 'replace',
                                    },
                                    {
                                        selectors: [{ dimension: 'RemoteService', match: '*petsearch-java*' }],
                                        replacements: [
                                            { target_dimension: 'RemoteService', value: 'petsearch-api-java' },
                                            { target_dimension: 'RemoteEnvironment', value: 'ecs:PetsiteECS-cluster' },
                                        ],
                                        action: 'replace',
                                    },
                                    {
                                        selectors: [{ dimension: 'RemoteService', match: '*payforadoption-go*' }],
                                        replacements: [
                                            { target_dimension: 'RemoteService', value: 'payforadoption-api-go' },
                                            { target_dimension: 'RemoteEnvironment', value: 'ecs:PetsiteECS-cluster' },
                                        ],
                                        action: 'replace',
                                    },
                                    {
                                        selectors: [{ dimension: 'RemoteService', match: '*Bedrock AgentCore*' }],
                                        replacements: [
                                            {
                                                target_dimension: 'RemoteService',
                                                value: 'WaggleAIOrchestrator.DEFAULT',
                                            },
                                            {
                                                target_dimension: 'RemoteEnvironment',
                                                value: 'bedrock-agentcore:default',
                                            },
                                        ],
                                        action: 'replace',
                                    },
                                    // Same hop when ADOT .NET reports it as a raw HttpClient call
                                    // (RemoteService 'bedrock-agentcore.<region>.amazonaws.com:443').
                                    {
                                        selectors: [{ dimension: 'RemoteService', match: '*bedrock-agentcore*' }],
                                        replacements: [
                                            {
                                                target_dimension: 'RemoteService',
                                                value: 'WaggleAIOrchestrator.DEFAULT',
                                            },
                                            {
                                                target_dimension: 'RemoteEnvironment',
                                                value: 'bedrock-agentcore:default',
                                            },
                                        ],
                                        action: 'replace',
                                    },
                                ],
                            },
                            kubernetes: {
                                cluster_name: this.cluster.clusterName,
                            },
                        },
                    },
                    traces: {
                        traces_collected: {
                            application_signals: {},
                        },
                    },
                    // OTLP receiver (4317 gRPC / 4318 HTTP) that forwards application OTel metrics,
                    // such as the PetSite custom meter, to the CloudWatch OTLP metrics endpoint
                    opentelemetry: {
                        collect: {
                            otlp: { grpc_endpoint: '0.0.0.0:4317', http_endpoint: '0.0.0.0:4318' },
                        },
                    },
                },
            },
        };

        // Zeus OTLP metrics export — sends Container Insights metrics to the CloudWatch OTLP endpoint
        if (CUSTOM_ENABLE_ZEUS) {
            const agentConfig = (cloudwatchConfig.agent as Record<string, Record<string, unknown>>).config;
            agentConfig.metrics = {
                metrics_collected: {
                    otlp: {
                        metrics_endpoint: `https://monitoring.${Stack.of(this).region}.amazonaws.com:443`,
                    },
                },
            };
        }

        cfnCloudWatchAddon.addPropertyOverride('ConfigurationValues', JSON.stringify(cloudwatchConfig));

        const iamRoleNetworkFlowAgent = new Role(this, 'NetworkFlowAgentRole', {
            description: 'Allows pods running in Amazon EKS cluster to access AWS resources.',
            managedPolicies: [
                ManagedPolicy.fromAwsManagedPolicyName('AmazonEKSClusterPolicy'),
                ManagedPolicy.fromAwsManagedPolicyName('CloudWatchNetworkFlowMonitorAgentPublishPolicy'),
            ],
            assumedBy: new ServicePrincipal('pods.eks.amazonaws.com').withSessionTags(),
        });

        const networkFlowAgentAddon = new Addon(this, 'networkFlowMonitoringAgentAddon', {
            cluster: this.cluster,
            addonName: 'aws-network-flow-monitoring-agent',
            preserveOnDelete: false,
        });

        const cfnNetworkFlowAddon = networkFlowAgentAddon.node.defaultChild as CfnAddon;
        cfnNetworkFlowAddon.addPropertyOverride('PodIdentityAssociations', [
            {
                ServiceAccount: 'aws-network-flow-monitor-agent-service-account',
                RoleArn: iamRoleNetworkFlowAgent.roleArn,
            },
        ]);
    }

    /**
     * Copies the SpringClean exemption tags onto the default nodegroup's Auto Scaling Group.
     * EKS managed nodegroups do not propagate their tags to the underlying ASG, and
     * SpringClean evaluates the ASG's own tags, so without this it scales the nodes to
     * zero and the EKS-hosted PetSite frontend goes down.
     */
    private tagNodegroupAutoScalingGroup(): void {
        const nodegroup = this.cluster.defaultNodegroup;
        if (!nodegroup) return;

        const describeNodegroup = new AwsCustomResource(this, 'DescribeDefaultNodegroup', {
            onUpdate: {
                service: 'EKS',
                action: 'describeNodegroup',
                parameters: {
                    clusterName: this.cluster.clusterName,
                    nodegroupName: nodegroup.nodegroupName,
                },
                physicalResourceId: PhysicalResourceId.of(`${nodegroup.nodegroupName}-asg-lookup`),
                outputPaths: ['nodegroup.resources.autoScalingGroups.0.name'],
            },
            policy: AwsCustomResourcePolicy.fromStatements([
                new PolicyStatement({
                    actions: ['eks:DescribeNodegroup'],
                    resources: [nodegroup.nodegroupArn],
                }),
            ]),
        });
        const autoScalingGroupName = describeNodegroup.getResponseField('nodegroup.resources.autoScalingGroups.0.name');

        new AwsCustomResource(this, 'TagDefaultNodegroupAsg', {
            onUpdate: {
                service: 'AutoScaling',
                action: 'createOrUpdateTags',
                parameters: {
                    Tags: (['auto-stop', 'auto-delete'] as const).map((key) => ({
                        ResourceId: autoScalingGroupName,
                        ResourceType: 'auto-scaling-group',
                        Key: key,
                        Value: TAGS[key],
                        PropagateAtLaunch: true,
                    })),
                },
                physicalResourceId: PhysicalResourceId.of(`${nodegroup.nodegroupName}-asg-springclean-tags`),
            },
            policy: AwsCustomResourcePolicy.fromStatements([
                new PolicyStatement({
                    actions: ['autoscaling:CreateOrUpdateTags'],
                    resources: ['*'],
                    conditions: {
                        StringEquals: { 'aws:ResourceTag/eks:cluster-name': this.cluster.clusterName },
                    },
                }),
            ]),
        });
    }

    private setupSuppressions(): void {
        NagSuppressions.addResourceSuppressions(
            this.cluster,
            [
                {
                    id: 'AwsSolutions-IAM4',
                    reason: 'CDK EKS automation requires multiple * access',
                },
                {
                    id: 'AwsSolutions-IAM5',
                    reason: 'EKS Creation Role requires star access',
                },
                {
                    id: 'AwsSolutions-EKS1',
                    reason: 'Public API are needed to manage the cluster from CloudShell in the workshop',
                },
            ],
            true,
        );

        NagSuppressions.addStackSuppressions(
            Stack.of(this),
            [
                {
                    id: 'AwsSolutions-IAM4',
                    reason: 'CDK EKS automation requires multiple * access',
                },
                {
                    id: 'AwsSolutions-IAM5',
                    reason: 'EKS Creation Role requires star access',
                },
                {
                    id: 'AwsSolutions-SF1',
                    reason: 'Step functions are implemented by CDK EKS Construct and out of scope',
                },
                {
                    id: 'AwsSolutions-SF2',
                    reason: 'Step functions are implemented by CDK EKS Construct and out of scope',
                },
                {
                    id: 'AwsSolutions-L1',
                    reason: 'Lambda functions are implemented by CDK EKS Construct and out of scope',
                },
                {
                    id: 'Workshop-CWL2',
                    reason: 'Cluste resource provider do not implement log retention',
                },
                {
                    id: 'Workshop-Lambda1',
                    reason: 'AwsCustomResource provider Lambda is implemented by CDK and out of scope',
                },
            ],
            true,
        );
    }

    private createExports(): void {
        new CfnOutput(this, 'ClusterArn', {
            value: this.cluster.clusterArn,
            exportName: EKS_CLUSTER_ARN_EXPORT_NAME,
            description: 'ARN of the EKS cluster',
        });

        new CfnOutput(this, 'ClusterName', {
            value: this.cluster.clusterName,
            exportName: EKS_CLUSTER_NAME_EXPORT_NAME,
            description: 'Name of the EKS cluster for kubectl configuration',
        });

        new CfnOutput(this, 'SecurityGroupId', {
            value: this.cluster.clusterSecurityGroupId,
            exportName: EKS_SECURITY_GROUP_ID_EXPORT_NAME,
            description: 'Security group ID for EKS cluster network access',
        });

        new CfnOutput(this, 'KubectlRoleArn', {
            value: this.cluster.kubectlRole!.roleArn,
            exportName: EKS_KUBECTL_ROLE_ARN_EXPORT_NAME,
            description: 'IAM role ARN for kubectl operations on the EKS cluster',
        });

        new CfnOutput(this, 'OpenIdConnectProviderArn', {
            value: this.cluster.openIdConnectProvider.openIdConnectProviderArn,
            exportName: EKS_OPEN_ID_CONNECT_PROVIDER_ARN_EXPORT_NAME,
            description: 'OIDC provider ARN for EKS service account IAM role integration',
        });

        new CfnOutput(this, 'KubectlSecurityGroupId', {
            value: this.cluster.kubectlSecurityGroup!.securityGroupId,
            exportName: EKS_KUBECTL_SECURITY_GROUP_ID_EXPORT_NAME,
            description: 'Security group ID for kubectl Lambda function',
        });

        new CfnOutput(this, 'KubectlLambdaRoleArn', {
            value: this.cluster.kubectlLambdaRole!.roleArn,
            exportName: EKS_KUBECTL_LAMBDA_ROLE_ARN_EXPORT_NAME,
            description: 'IAM role ARN for the kubectl Lambda function',
        });
    }

    public static importFromExports(
        scope: Construct,
        id: string,
    ): { cluster: ICluster; securityGroup: ISecurityGroup } {
        const clusterName = Fn.importValue(EKS_CLUSTER_NAME_EXPORT_NAME);
        const securityGroupId = Fn.importValue(EKS_SECURITY_GROUP_ID_EXPORT_NAME);
        const kubectlRoleArn = Fn.importValue(EKS_KUBECTL_ROLE_ARN_EXPORT_NAME);
        const kubectlLambdaRoleArn = Fn.importValue(EKS_KUBECTL_LAMBDA_ROLE_ARN_EXPORT_NAME);
        const openIdConnectProviderArn = Fn.importValue(EKS_OPEN_ID_CONNECT_PROVIDER_ARN_EXPORT_NAME);
        const kubectlSecurityGroupId = Fn.importValue(EKS_KUBECTL_SECURITY_GROUP_ID_EXPORT_NAME);
        const kubectlRole = Role.fromRoleArn(scope, `${id}-KubectlRole`, kubectlRoleArn);
        const kubectlLambdaRole = Role.fromRoleArn(scope, `${id}-KubectlLambdaRole`, kubectlLambdaRoleArn);
        const kubectlSecurityGroup = SecurityGroup.fromSecurityGroupId(
            scope,
            `${id}-KubectlSecurityGroup`,
            kubectlSecurityGroupId,
        );
        const openIdConnectProvider = OpenIdConnectProvider.fromOpenIdConnectProviderArn(
            scope,
            `${id}-OpenIdConnectProvider`,
            openIdConnectProviderArn,
        );

        const clusterSecurityGroup = SecurityGroup.fromSecurityGroupId(
            scope,
            `${id}-ClusterSecurityGroup`,
            securityGroupId,
        );

        const cluster = Cluster.fromClusterAttributes(scope, `${id}-Cluster`, {
            clusterName: clusterName,
            kubectlRoleArn: kubectlRole.roleArn,
            kubectlLambdaRole: kubectlLambdaRole,
            openIdConnectProvider: openIdConnectProvider,
            kubectlSecurityGroupId: kubectlSecurityGroup.securityGroupId,
            kubectlLayer: new KubectlV33Layer(scope, 'kubectl'),
            clusterSecurityGroupId: clusterSecurityGroup.securityGroupId,
        });

        const securityGroup = SecurityGroup.fromSecurityGroupId(scope, `${id}-SecurityGroup`, securityGroupId);

        return { cluster, securityGroup };
    }
}
