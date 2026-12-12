/*
Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
SPDX-License-Identifier: Apache-2.0
*/

/**
 * Pet Food microservice construct (Rust on ECS Fargate).
 *
 * Deploys the pet food catalog and shopping cart service:
 *
 * - **ECS Fargate** with CloudWatch agent sidecar and FireLens log routing
 * - **DynamoDB** access for food catalog and cart persistence
 * - **S3/CloudFront** access for food image assets
 * - **EventBridge** integration for emitting food lifecycle events
 * - **OpenTelemetry Rust SDK** for distributed tracing with custom spans
 * - **Prometheus metrics** endpoint for custom business and database metrics
 *
 * > **Observability highlight**: The Rust service demonstrates manual OpenTelemetry
 * > instrumentation with custom spans for database operations, business logic tracing,
 * > and Prometheus metrics export — showing how to instrument a compiled language
 * > without auto-instrumentation agent support.
 *
 * @packageDocumentation
 */
import { EcsService, EcsServiceProperties } from '../constructs/ecs-service';
import { Construct } from 'constructs';
import { ManagedPolicy, Policy, PolicyDocument } from 'aws-cdk-lib/aws-iam';
import { PARAMETER_STORE_PREFIX } from '../../bin/environment';
import { SSM_PARAMETER_NAMES } from '../../bin/constants';
import { NagSuppressions } from 'cdk-nag';
import { Utilities } from '../utils/utilities';
import { ITable } from 'aws-cdk-lib/aws-dynamodb';
import { IBucket } from 'aws-cdk-lib/aws-s3';
import { IEventBus } from 'aws-cdk-lib/aws-events';
import { Stack } from 'aws-cdk-lib';

/** Properties for the Pet Food ECS service, extending base ECS service configuration. */
export interface PetFoodProperties extends EcsServiceProperties {
    /** DynamoDB table for food catalog items */
    petFoodTable: ITable;
    /** DynamoDB table for shopping cart data */
    petFoodCartTable: ITable;
    /** S3 bucket containing food images served via CloudFront */
    assetsBucket: IBucket;
    /** Workshop event bus that stock and cart events are published to */
    eventBus: IEventBus;
}

/**
 * Pet Food ECS service (Rust/Axum).
 *
 * Deploys the food catalog and cart API with DynamoDB persistence,
 * EventBridge event emission, and OpenTelemetry Rust SDK instrumentation.
 * Environment variables are resolved at runtime from SSM Parameter Store.
 */
export class PetFoodECSService extends EcsService {
    constructor(scope: Construct, id: string, properties: PetFoodProperties) {
        const environmentVariables = {
            ...properties.additionalEnvironment,
            PETFOOD_PARAM_PREFIX: PARAMETER_STORE_PREFIX,
            PETFOOD_IMAGES_CDN_URL: SSM_PARAMETER_NAMES.IMAGES_CDN_URL,
            PETFOOD_PET_ADOPTION_TABLE_NAME: SSM_PARAMETER_NAMES.PET_ADOPTION_TABLE_NAME,
            PETFOOD_FOODS_TABLE_NAME: SSM_PARAMETER_NAMES.PET_FOODS_TABLE_NAME,
            PETFOOD_CARTS_TABLE_NAME: SSM_PARAMETER_NAMES.PET_FOODS_CART_TABLE_NAME,
            PETFOOD_EVENT_BUS_NAME: SSM_PARAMETER_NAMES.EVENT_BUS_NAME,
            AWS_REGION: Stack.of(scope).region,
            AWS_PAGER: '',
        };
        super(scope, id, {
            ...properties,
            additionalEnvironment: environmentVariables,
        });

        // new ApplicationSignalsIntegration(this, 'petlist-integration', {
        //     taskDefinition: this.taskDefinition,
        //     instrumentation: {
        //         sdkVersion: RustInstr.V0_9_0,
        //     },
        //     serviceName: `${properties.name}-Service`,
        //     cloudWatchAgentSidecar: {
        //         containerName: 'ecs-cwagent',
        //         enableLogging: true,
        //         cpu: 256,
        //         memoryLimitMiB: 512,
        //     },
        // });

        // NagSuppressions.addResourceSuppressions(this.taskDefinition, [
        //     {
        //         id: 'AwsSolutions-ECS7',
        //         reason: 'False positive, the Application Signal container has logging enabled as a sidecar',
        //     },
        // ]);

        // Utilities.TagConstruct(this, {
        //     'app:owner': 'petstore',
        //     'app:project': 'workshop',
        //     'app:name': properties.name,
        //     'app:computType': properties.computeType,
        //     'app:hostType:': properties.hostType,
        // });

        // TODO: Re-enable after petfood-api-rs service and GET /health/status operation are discovered by ApplicationSignals
        //if (properties.enableSLO) {
        // new CfnServiceLevelObjective(this, 'PetFoodApiSLO', {
        //     name: 'PetFoodApiSLO',
        //     description: 'SLO for GET /health/status endpoint latency <= 4000ms',
        //     sli: {
        //         sliMetric: {
        //             keyAttributes: {
        //                 Type: 'Service',
        //                 Name: 'petfood-api-rs',
        //                 Environment: 'ecs:PetsiteECS-cluster',
        //             },
        //             operationName: 'GET /health/status',
        //             metricType: 'LATENCY',
        //             periodSeconds: 60,
        //         },
        //         metricThreshold: 4000,
        //         comparisonOperator: 'LessThan',
        //     },
        //     goal: {
        //         interval: {
        //             rollingInterval: {
        //                 duration: 1,
        //                 durationUnit: 'DAY',
        //             },
        //         },
        //         attainmentGoal: 90.0,
        //     },
        // });
        //xw}
    }

    addPermissions(properties: PetFoodProperties): void {
        properties.petFoodTable.grantReadWriteData(this.taskRole);
        properties.petFoodCartTable.grantReadWriteData(this.taskRole);
        properties.assetsBucket.grantReadWrite(this.taskRole);
        // The service publishes to the workshop bus (/petstore/eventbusname), not the default bus
        properties.eventBus.grantPutEventsTo(this.taskRole);

        this.taskRole.addManagedPolicy(
            ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy'),
        );

        this.taskRole.addManagedPolicy(ManagedPolicy.fromAwsManagedPolicyName('AWSXRayDaemonWriteAccess'));

        // Pre-attached for the AMP-on-ECS module: the participant policy can no longer attach it, and the
        // OTel collector sidecar added in that module remote-writes to the participant's AMP workspace.
        this.taskRole.addManagedPolicy(ManagedPolicy.fromAwsManagedPolicyName('AmazonPrometheusRemoteWriteAccess'));

        const taskPolicy = new Policy(this, 'taskPolicy', {
            policyName: 'PetFoodTaskPolicy',
            document: new PolicyDocument({
                statements: [
                    EcsService.getDefaultSSMPolicy(this, PARAMETER_STORE_PREFIX),
                    EcsService.getDefaultEventBridgePolicy(this),
                ],
            }),
            roles: [this.taskRole],
        });

        NagSuppressions.addResourceSuppressions(
            taskPolicy,
            [
                {
                    id: 'AwsSolutions-IAM4',
                    reason: 'Managed Policies are acceptable for the task role',
                },
                {
                    id: 'AwsSolutions-IAM5',
                    reason: 'Permissions are acceptable for the task role',
                },
            ],
            true,
        );

        NagSuppressions.addResourceSuppressions(
            this.taskRole,
            [
                {
                    id: 'AwsSolutions-IAM4',
                    reason: 'Managed Policies are acceptable for the task role',
                },
                {
                    id: 'AwsSolutions-IAM5',
                    reason: 'Permissions are acceptable for the task role',
                },
            ],
            true,
        );
    }

    createOutputs(properties: PetFoodProperties): void {
        if (!this.loadBalancedService && !properties.disableService) {
            throw new Error('Service is not defined');
        } else {
            Utilities.createSsmParameters(
                this,
                PARAMETER_STORE_PREFIX,
                new Map(
                    Object.entries({
                        [SSM_PARAMETER_NAMES.FOOD_API_URL]: `http://${this.loadBalancedService?.loadBalancer.loadBalancerDnsName}/api/foods`,
                        [SSM_PARAMETER_NAMES.PET_FOOD_METRICS_URL]: `http://${this.loadBalancedService?.loadBalancer.loadBalancerDnsName}/metrics`,
                        [SSM_PARAMETER_NAMES.PET_FOOD_CART_URL]: `http://${this.loadBalancedService?.loadBalancer.loadBalancerDnsName}/api/cart`,
                    }),
                ),
            );
        }
    }
}
