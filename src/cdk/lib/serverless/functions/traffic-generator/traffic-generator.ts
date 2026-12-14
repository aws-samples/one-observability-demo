/*
Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
SPDX-License-Identifier: Apache-2.0
*/

/**
 * Traffic Generator Lambda function construct.
 *
 * Simulates user journeys through the pet adoption application on a schedule,
 * generating realistic traffic patterns for observability dashboards and alerting.
 * Uses Node.js with Lambda Insights and OpenTelemetry Node.js layer.
 *
 * @packageDocumentation
 */
import {
    WokshopLambdaFunction,
    WorkshopLambdaFunctionProperties,
    getLambdaInsightsLayerArn,
    getOpenTelemetryNodeJSLayerArn,
} from '../../../constructs/lambda';
import { Construct } from 'constructs';
import { ManagedPolicy, Policy, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { ILayerVersion, LayerVersion } from 'aws-cdk-lib/aws-lambda';
import { BundlingOptions } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LambdaRestApi } from 'aws-cdk-lib/aws-apigateway';
import { NagSuppressions } from 'cdk-nag';
import { SSM_PARAMETER_NAMES } from '../../../../bin/constants';
import { Stack } from 'aws-cdk-lib';
import { Rule, RuleTargetInput, Schedule } from 'aws-cdk-lib/aws-events';
import { LambdaFunction } from 'aws-cdk-lib/aws-events-targets';
import {
    CONCURRENT_USERS,
    ENABLE_WAGGLE_TRAFFIC,
    PARAMETER_STORE_PREFIX,
    WAGGLE_TRAFFIC_SCHEDULE,
} from '../../../../bin/environment';

const WAGGLE_STATE_PARAMETER = `${PARAMETER_STORE_PREFIX}/waggle-traffic-state`;
// import { CfnServiceLevelObjective } from 'aws-cdk-lib/aws-applicationsignals';

/**
 * Node.js Lambda that generates synthetic traffic against the workshop microservices.
 * The event's `scenario` picks the work: petsite journeys (default), one Waggle chat turn, or the petsearch fault switch.
 */
export class TrafficGeneratorFunction extends WokshopLambdaFunction {
    public api: LambdaRestApi;
    constructor(scope: Construct, id: string, properties: WorkshopLambdaFunctionProperties) {
        super(scope, id, properties);

        this.createOutputs();

        if (ENABLE_WAGGLE_TRAFFIC) {
            new Rule(this, 'WaggleScheduleRule', {
                schedule: Schedule.expression(WAGGLE_TRAFFIC_SCHEDULE),
            }).addTarget(
                new LambdaFunction(this.function, { event: RuleTargetInput.fromObject({ scenario: 'waggle' }) }),
            );
        }

        // TODO: Re-enable after Lambda services are discovered by ApplicationSignals
        // Lambda SLO temporarily removed - services need to be invoked first for discovery
        // new CfnServiceLevelObjective(this, 'TrafficGeneratorLambdaServiceSLO', {
        //     name: 'TrafficGeneratorLambdaServiceSLO',
        //     description: 'SLO for traffic-generator-node/LambdaService latency <= 5000ms',
        //     sli: {
        //         sliMetric: {
        //             keyAttributes: {
        //                 Type: 'Service',
        //                 Name: 'traffic-generator-node',
        //                 Environment: 'lambda:default',
        //             },
        //             operationName: 'traffic-generator-node/FunctionHandler',
        //             metricType: 'LATENCY',
        //             periodSeconds: 60,
        //         },
        //         metricThreshold: 5000,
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
    }
    addFunctionPermissions(): void {
        if (this.function) {
            this.function.role?.addManagedPolicy(
                ManagedPolicy.fromAwsManagedPolicyName('CloudWatchLambdaInsightsExecutionRolePolicy'),
            );
            this.function.role?.addManagedPolicy(
                ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
            );

            new Policy(this, 'GetParameterPolicy', {
                statements: [
                    new PolicyStatement({
                        resources: [
                            `arn:aws:ssm:${Stack.of(this).region}:${
                                Stack.of(this).account
                            }:parameter${PARAMETER_STORE_PREFIX}/${SSM_PARAMETER_NAMES.PETSITE_URL}`,
                        ],
                        actions: ['ssm:GetParameter'],
                    }),
                    new PolicyStatement({
                        resources: [
                            `arn:aws:ssm:${Stack.of(this).region}:${Stack.of(this).account}:parameter${WAGGLE_STATE_PARAMETER}`,
                        ],
                        actions: ['ssm:GetParameter', 'ssm:PutParameter'],
                    }),
                ],
                roles: [this.function.role!],
            });

            NagSuppressions.addResourceSuppressions(
                this.function.role!,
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
    }
    createOutputs(): void {}
    getEnvironmentVariables(): { [key: string]: string } | undefined {
        return {
            PETSITE_URL_PARAMETER_NAME: `${PARAMETER_STORE_PREFIX}/${SSM_PARAMETER_NAMES.PETSITE_URL}`,
            CONCURRENT_USERS: `${CONCURRENT_USERS}`,
            WAGGLE_STATE_PARAMETER_NAME: WAGGLE_STATE_PARAMETER,
            OTEL_NODE_DISABLED_INSTRUMENTATIONS: 'none',
            OTEL_AWS_APPLICATION_SIGNALS_ENABLED: 'true',
            OTEL_METRICS_EXPORTER: 'none',
            OTEL_LOGS_EXPORTER: 'none',
            OTEL_SERVICE_NAME: 'traffic-generator-node',
            OTEL_SERVICE_VERSION: '0.1.0',
            OTEL_RESOURCE_ATTRIBUTES: 'service.namespace=petadoptions',
            AWS_LAMBDA_EXEC_WRAPPER: '/opt/otel-instrument',
        };
    }

    getBundling(): BundlingOptions {
        return {
            externalModules: [],
            nodeModules: ['@aws-sdk/client-ecs', '@aws-sdk/client-ssm'],
        };
    }

    getLayers(): ILayerVersion[] {
        return [
            LayerVersion.fromLayerVersionArn(
                this,
                'LambdaInsightsLayer',
                getLambdaInsightsLayerArn(Stack.of(this).region),
            ),
            LayerVersion.fromLayerVersionArn(
                this,
                'OpenTelemetryLayer',
                getOpenTelemetryNodeJSLayerArn(Stack.of(this).region),
            ),
        ];
    }
}
