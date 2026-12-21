/*
Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
SPDX-License-Identifier: Apache-2.0
*/

/**
 * Environment configuration module for the One Observability Workshop.
 *
 * This module defines environment-specific constants and configuration values
 * used throughout the CDK application for consistent deployment across different
 * AWS environments and regions.
 *
 * @packageDocumentation
 */

/**
 * Environment configuration and defaults for the One Observability Workshop.
 *
 * This module provides configuration constants that can be overridden via environment
 * variables or CDK context. It loads environment variables from a .env file and
 * provides sensible defaults for the workshop deployment.
 *
 * @packageDocumentation
 */

import { Runtime } from 'aws-cdk-lib/aws-lambda';
import { Runtime as CanaryRuntime, RuntimeFamily } from 'aws-cdk-lib/aws-synthetics';
import { RetentionDays } from 'aws-cdk-lib/aws-logs';
import { AuroraPostgresEngineVersion } from 'aws-cdk-lib/aws-rds';
import * as dotenv from 'dotenv';
import { MicroserviceApplicationPlacement } from '../lib/stages/applications';
import { WorkshopLambdaFunctionProperties } from '../lib/constructs/lambda';
import { Duration } from 'aws-cdk-lib';
import { ContainerArchitecture } from './constants';

/**
 * Host type enumeration for microservice deployment.
 * Defines where microservices can be deployed.
 */
export enum HostType {
    /** Amazon Elastic Container Service */
    ECS = 'ECS',
    /** Amazon Elastic Kubernetes Service */
    EKS = 'EKS',
    /** Only build the container without deploying the app */
    None = 'None',
}

/**
 * Compute type enumeration for container workloads.
 * Defines the compute platform for running containers.
 */
export enum ComputeType {
    /** Amazon EC2 instances */
    EC2 = 'EC2',
    /** AWS Fargate serverless compute */
    Fargate = 'Fargate',
}

// Load environment variables from .env file
dotenv.config();

/** AWS Account ID from environment variable */
export const ACCOUNT_ID = process.env.AWS_ACCOUNT_ID;

/** AWS Region from environment variable */
export const REGION = process.env.AWS_REGION;

/** S3 bucket name for configuration storage */
export const CONFIG_BUCKET = process.env.CONFIG_BUCKET;

/** GitHub organization name, defaults to 'aws-samples' */
export const ORGANIZATION_NAME = process.env.ORGANIZATION_NAME || 'aws-samples';

/** Repository name, defaults to 'one-observability-demo' */
export const REPOSITORY_NAME = process.env.REPOSITORY_NAME || 'one-observability-demo';

/** Git branch name for the pipeline source */
export const BRANCH_NAME = process.env.BRANCH_NAME || 'feat/cdkpipeline';

/** Working directory for CDK operations */
export const WORKING_FOLDER = process.env.WORKING_FOLDER || 'src/cdk';

/** Max number of concurrent users for traffic generator. User 0 to disable */
export const CONCURRENT_USERS = process.env.CONCURRENT_USERS ? Number(process.env.CONCURRENT_USERS) : 5;

/** Default tags applied to all resources */
export const TAGS = {
    environment: 'non-prod',
    application: 'One Observability Workshop',
    stackName: process.env.STACK_NAME || 'MissingStackName',
    /**
     * Exempts all workshop resources from AWS SpringClean's daily stop cycle.
     * Without this, SpringClean scales EC2/ASG-backed resources (e.g. the EKS
     * managed nodegroup's Auto Scaling Group) to zero at shift end, taking down
     * the EKS-hosted PetSite frontend outside business hours. This only
     * controls the *stop* action; deletion is separately governed by the
     * `auto-delete` tag applied at the top-level CloudFormation stack.
     */
    'auto-stop': 'no',
};

/** Default retention period for logs */
export const DEFAULT_RETENTION_DAYS = RetentionDays.ONE_WEEK; // TODO: Find a way to parametrize this

/** Core infrastructure properties for the workshop */
export const CORE_PROPERTIES = {
    /** Whether to create a new VPC or use existing one */
    createVpc: process.env.CREATE_VPC == 'false' || true,
    /** CIDR range for the VPC */
    vpcCidr: process.env.VPC_CIDR || '10.0.0.0/16',
    /** Existing VPC ID to use instead of creating new one */
    vpcId: process.env.VPC_ID || undefined,
    /** Create CloudTrail and Cloudwatch logs for events */
    createCloudTrail: process.env.CREATE_CLOUDTRAIL == 'false' || true,
    /** Default retention for logs in the core components */
    defaultRetentionDays: DEFAULT_RETENTION_DAYS,
};

/** Microservices definitions */
/** Microservices definitions for the pet adoption application */

/** Pay for Adoption microservice configuration (Go implementation) */
export const PAYFORADOPTION_GO = {
    name: 'payforadoption-go',
    dockerFilePath: 'src/applications/microservices/payforadoption-go',
    hostType: HostType.ECS,
    computeType: ComputeType.Fargate,
    disableService: false,
    architecture: ContainerArchitecture.AMD64,
};

/** Pet List Adoptions microservice configuration (Go implementation) */
export const PETLISTADOPTIONS_PY = {
    name: 'petlistadoption-py',
    dockerFilePath: 'src/applications/microservices/petlistadoptions-py',
    hostType: HostType.ECS,
    computeType: ComputeType.Fargate,
    disableService: false,
    architecture: ContainerArchitecture.AMD64,
};

/** Pet Search microservice configuration (Java implementation) */
export const PETSEARCH_JAVA = {
    name: 'petsearch-java',
    dockerFilePath: 'src/applications/microservices/petsearch-java',
    hostType: HostType.ECS,
    computeType: ComputeType.Fargate,
    disableService: false,
    architecture: ContainerArchitecture.AMD64,
};

/** Pet Site frontend application configuration (deployed on EKS) */
export const PETSITE_NET = {
    name: 'petsite-net',
    dockerFilePath: 'src/applications/microservices/petsite-net/petsite',
    hostType: HostType.EKS,
    computeType: ComputeType.Fargate,
    disableService: false,
    manifestPath: 'lib/microservices/manifests/petsite-deployment.yaml',
    architecture: ContainerArchitecture.AMD64,
};

/** Pet Status Updater microservice configuration */
export const PETFOOD_RS = {
    name: 'petfood-rs',
    dockerFilePath: 'src/applications/microservices/petfood-rs',
    hostType: HostType.ECS,
    computeType: ComputeType.Fargate,
    disableService: false,
    architecture: ContainerArchitecture.AMD64,
};

/** Waggle AI multi-agent system: 5 ARM64 agents sharing one build context, deployed via AgentCore. */
const WAGGLE_AI_AGENTS_CONTEXT = 'src/applications/microservices/waggle_ai_agents';
const waggleAiAgent = (name: string, dockerfile: string) => ({
    name,
    dockerFilePath: WAGGLE_AI_AGENTS_CONTEXT,
    dockerfile,
    hostType: HostType.None, // container build only; deployed via Bedrock AgentCore
    computeType: ComputeType.Fargate,
    disableService: true,
    architecture: ContainerArchitecture.ARM64,
});

export const WAGGLE_AI_ORCHESTRATOR = waggleAiAgent('waggle-ai-orchestrator', 'deploy/Dockerfile.orchestrator');
export const WAGGLE_AI_NUTRITION = waggleAiAgent('waggle-ai-nutrition', 'deploy/Dockerfile.nutrition');
export const WAGGLE_AI_ORDERING = waggleAiAgent('waggle-ai-ordering', 'deploy/Dockerfile.ordering');
export const WAGGLE_AI_ADOPTION = waggleAiAgent('waggle-ai-adoption', 'deploy/Dockerfile.adoption');
export const WAGGLE_AI_CONCIERGE = waggleAiAgent('waggle-ai-concierge', 'deploy/Dockerfile.concierge');

export const WAGGLE_AI_AGENTS = [
    WAGGLE_AI_ORCHESTRATOR,
    WAGGLE_AI_NUTRITION,
    WAGGLE_AI_ORDERING,
    WAGGLE_AI_ADOPTION,
    WAGGLE_AI_CONCIERGE,
];

/** Complete list of all microservice applications */
export const APPLICATION_LIST = [
    PAYFORADOPTION_GO,
    PETLISTADOPTIONS_PY,
    PETSEARCH_JAVA,
    PETSITE_NET,
    PETFOOD_RS,
    ...WAGGLE_AI_AGENTS,
];

/** Map of microservice names to their deployment configurations */
export const MICROSERVICES_PLACEMENT = new Map<string, MicroserviceApplicationPlacement>([
    [PAYFORADOPTION_GO.name, PAYFORADOPTION_GO],
    [PETLISTADOPTIONS_PY.name, PETLISTADOPTIONS_PY],
    [PETSEARCH_JAVA.name, PETSEARCH_JAVA],
    [PETSITE_NET.name, PETSITE_NET],
    [PETFOOD_RS.name, PETFOOD_RS],
    ...WAGGLE_AI_AGENTS.map((a) => [a.name, a] as [string, MicroserviceApplicationPlacement]),
]);

/** Paths to pet image assets for seeding the application */
export const PET_IMAGES = [
    '../../static/images/bunnies.zip',
    '../../static/images/kittens.zip',
    '../../static/images/puppies.zip',
    '../../static/images/petfood.zip',
];

/** Prefix for AWS Systems Manager Parameter Store parameters */
export const PARAMETER_STORE_PREFIX = process.env.PARAMETER_STORE_BASE_PATH || '/petstore';

/** Lambda function configuration for pet status updater */
export const STATUS_UPDATER_FUNCTION = {
    name: 'petupdater-node',
    runtime: Runtime.NODEJS_22_X,
    depsLockFilePath: '../applications/lambda/petstatusupdater-node/package-lock.json',
    entry: '../applications/lambda/petstatusupdater-node/index.js',
    memorySize: 128,
    handler: 'handler',
    enableSchedule: false,
};

export const TRAFFIC_GENERATOR_FUNCTION = {
    name: 'traffic-generator-node',
    runtime: Runtime.NODEJS_22_X,
    depsLockFilePath: '../applications/lambda/traffic-generator-node/package-lock.json',
    entry: '../applications/lambda/traffic-generator-node/index.js',
    memorySize: 128,
    handler: 'handler',
    scheduleExpression: 'rate(2 minutes)',
    enableSchedule: CONCURRENT_USERS > 0,
    // A Waggle chat turn can take minutes while the agents work.
    timeout: Duration.seconds(300),
};

export const PETFOOD_IMAGE_GENERATOR_FUNCTION = {
    name: 'petfood-image-generator-python',
    runtime: Runtime.PYTHON_3_13,
    entry: '../applications/lambda/petfood-image-generator-python',
    index: 'lambda_function.py',
    memorySize: 128,
    handler: 'lambda_handler',
    enableSchedule: false,
};

export const PETFOOD_CLEANUP_PROCESSOR_FUNCTION = {
    name: 'petfood-cleanup-processor-node',
    runtime: Runtime.NODEJS_22_X,
    depsLockFilePath: '../applications/lambda/petfood-cleanup-processor-node/package-lock.json',
    entry: '../applications/lambda/petfood-cleanup-processor-node/index.js',
    memorySize: 128,
    handler: 'handler',
    enableSchedule: false,
};

export const PETFOOD_STOCK_PROCESSOR_FUNCTION = {
    name: 'petfood-stock-processor-node',
    runtime: Runtime.NODEJS_22_X,
    depsLockFilePath: '../applications/lambda/petfood-stock-processor-node/package-lock.json',
    entry: '../applications/lambda/petfood-stock-processor-node/index.js',
    memorySize: 128,
    handler: 'handler',
    enableSchedule: false,
};

export const RDS_SEEDER_FUNCTION = {
    name: 'rds-seeder',
    runtime: Runtime.PYTHON_3_13,
    entry: '../applications/lambda/rds-seeder-python',
    index: 'index.py',
    memorySize: 256,
    handler: 'lambda_handler',
};

export const USER_CREATOR_FUNCTION = {
    name: 'user-creator',
    runtime: Runtime.PYTHON_3_13,
    entry: '../applications/lambda/user-creator-python',
    index: 'index.py',
    memorySize: 256,
    handler: 'lambda_handler',
};

export const DYNAMO_CAPACITY_TEST_FUNCTION = {
    name: 'dynamo-capacity-test',
    runtime: Runtime.PYTHON_3_13,
    entry: '../applications/lambda/dynamo-capacity-test-python',
    index: 'lambda_function.py',
    memorySize: 128,
    handler: 'lambda_handler',
    timeout: Duration.seconds(60),
};

/** Map of Lambda function names to their configurations */
export const LAMBDA_FUNCTIONS = new Map<string, WorkshopLambdaFunctionProperties>([
    [STATUS_UPDATER_FUNCTION.name, STATUS_UPDATER_FUNCTION],
    [TRAFFIC_GENERATOR_FUNCTION.name, TRAFFIC_GENERATOR_FUNCTION],
    [PETFOOD_CLEANUP_PROCESSOR_FUNCTION.name, PETFOOD_CLEANUP_PROCESSOR_FUNCTION],
    [PETFOOD_STOCK_PROCESSOR_FUNCTION.name, PETFOOD_STOCK_PROCESSOR_FUNCTION],
    [PETFOOD_IMAGE_GENERATOR_FUNCTION.name, PETFOOD_IMAGE_GENERATOR_FUNCTION],
    [RDS_SEEDER_FUNCTION.name, RDS_SEEDER_FUNCTION],
    [USER_CREATOR_FUNCTION.name, USER_CREATOR_FUNCTION],
    [DYNAMO_CAPACITY_TEST_FUNCTION.name, DYNAMO_CAPACITY_TEST_FUNCTION],
]);

export const PETSITE_CANARY = {
    name: 'petsite-canary',
    runtime: new CanaryRuntime('syn-nodejs-puppeteer-11.0', RuntimeFamily.NODEJS),
    scheduleExpression: 'rate(1 minute)',
    handler: 'index.handler',
    path: '../applications/canaries/petsite-canary',
};

export const HOUSEKEEPING_CANARY = {
    name: 'housekeeping-canary',
    runtime: new CanaryRuntime('syn-nodejs-puppeteer-11.0', RuntimeFamily.NODEJS),
    scheduleExpression: 'rate(30 minutes)',
    handler: 'index.handler',
    path: '../applications/canaries/housekeeping',
};

export const CANARY_FUNCTIONS = new Map([
    [PETSITE_CANARY.name, PETSITE_CANARY],
    [HOUSEKEEPING_CANARY.name, HOUSEKEEPING_CANARY],
]);

/** Maximum number of Availability Zones to use for high availability */
export const MAX_AVAILABILITY_ZONES = 2;

/** Aurora PostgreSQL engine version for the workshop database */
export const AURORA_POSTGRES_VERSION = AuroraPostgresEngineVersion.VER_16_8;

/** This section contains all values that can be customized for the workshop deployment
 * Values can be overridden via CDK context or environment variables
 */

export const CUSTOM_ENABLE_EXPORT_PAGE = process.env.CUSTOM_ENABLE_EXPORT_PAGE == 'true' || false;
export const CUSTOM_ENABLE_WAF = process.env.CUSTOM_ENABLE_WAF == 'true' || false;
export const CUSTOM_ENABLE_CLOUDFRONT_LOGS = process.env.CUSTOM_ENABLE_CLOUDFRONT_LOGS == 'true' || false;
export const CUSTOM_ENABLE_GUARDDUTY_EKS_ADDON = process.env.CUSTOM_ENABLE_GUARDDUTY_EKS_ADDON == 'true' || false;
export const CUSTOM_ENABLE_NETWORKING_TRAIL = process.env.CUSTOM_ENABLE_NETWORKING_TRAIL == 'true' || false;
export const EKS_CLUSTER_ACCESS_ROLE_NAME = process.env.EKS_CLUSTER_ACCESS_ROLE_NAME || undefined;
export const CUSTOM_ENABLE_SLO = process.env.CUSTOM_ENABLE_SLO == 'true' || false;
export const CUSTOM_ENABLE_ZEUS = process.env.CUSTOM_ENABLE_ZEUS == 'true' || false;

/** Sends one Waggle chat turn through petsite on a schedule. */
export const ENABLE_WAGGLE_TRAFFIC = process.env.ENABLE_WAGGLE_TRAFFIC != 'false';
export const WAGGLE_TRAFFIC_SCHEDULE = process.env.WAGGLE_TRAFFIC_SCHEDULE || 'rate(30 minutes)';

/** Daily petsearch CPU regression for the profiles use case. Set to false to skip it. */
export const ENABLE_PROFILES_FAULT_SCHEDULE = process.env.ENABLE_PROFILES_FAULT_SCHEDULE != 'false';
/** EventBridge Scheduler expression, in UTC. */
export const PROFILES_FAULT_SCHEDULE = process.env.PROFILES_FAULT_SCHEDULE || 'cron(0 16 * * ? *)';
export const PROFILES_FAULT_DURATION_MINUTES = Number(process.env.PROFILES_FAULT_DURATION_MINUTES || '60');

/** Threat Detection and Incident Response (TDIR) feature flags */
export const CUSTOM_ENABLE_DETECTIVE = process.env.CUSTOM_ENABLE_DETECTIVE == 'true' || false;
export const CUSTOM_ENABLE_UDS = process.env.CUSTOM_ENABLE_UDS == 'true' || false;
export const CUSTOM_ENABLE_GUARDDUTY_DETECTOR = process.env.CUSTOM_ENABLE_GUARDDUTY_DETECTOR == 'true' || false;
export const CUSTOM_ENABLE_SECURITY_HUB = process.env.CUSTOM_ENABLE_SECURITY_HUB == 'true' || false;
export const CUSTOM_ENABLE_KNOWLEDGE_BASE = process.env.CUSTOM_ENABLE_KNOWLEDGE_BASE == 'true' || false;
export const CUSTOM_ENABLE_TDIR_REMEDIATION = process.env.CUSTOM_ENABLE_TDIR_REMEDIATION == 'true' || false;
export const CUSTOM_ENABLE_TDIR_ESCALATED_ROLE = process.env.CUSTOM_ENABLE_TDIR_ESCALATED_ROLE == 'true' || false;
export const CUSTOM_ENABLE_TDIR_REMEDIATION_ENFORCE =
    process.env.CUSTOM_ENABLE_TDIR_REMEDIATION_ENFORCE == 'true' || false;
export const CUSTOM_ENABLE_UDS_WAF_LOGS = process.env.CUSTOM_ENABLE_UDS_WAF_LOGS == 'true' || false;
export const CUSTOM_ENABLE_UDS_CLOUDTRAIL_LOGS = process.env.CUSTOM_ENABLE_UDS_CLOUDTRAIL_LOGS == 'true' || false;
export const CUSTOM_ENABLE_UDS_GUARDDUTY_FINDINGS = process.env.CUSTOM_ENABLE_UDS_GUARDDUTY_FINDINGS == 'true' || false;
export const CUSTOM_ENABLE_UDS_BEDROCK_AGENTCORE_LOGS =
    process.env.CUSTOM_ENABLE_UDS_BEDROCK_AGENTCORE_LOGS == 'true' || false;
export const CUSTOM_ENABLE_UDS_EKS_LOGS = process.env.CUSTOM_ENABLE_UDS_EKS_LOGS == 'true' || false;
export const CUSTOM_ENABLE_UDS_CLOUDFRONT_LOGS = process.env.CUSTOM_ENABLE_UDS_CLOUDFRONT_LOGS == 'true' || false;

/**
 * CloudWatch Omni feature flags. These default to on, unlike the flags above, because Omni space setup cannot
 * create its own IAM roles under the hardened participant policy. Set either to the string 'false' to opt out.
 */
export const CUSTOM_ENABLE_OMNI_ROLES = process.env.CUSTOM_ENABLE_OMNI_ROLES != 'false';
export const CUSTOM_ENABLE_OMNI_ONLINE_EVAL_ROLE = process.env.CUSTOM_ENABLE_OMNI_ONLINE_EVAL_ROLE != 'false';
/**
 * Pre-provisions the AWS Ops Agent IAM roles (`OpsAgentRole-AgentSpace` and
 * `OpsAgentRole-WebappAdmin`). Defaults to on. Set to the string 'false' to opt out.
 * Must be enabled whenever CUSTOM_ENABLE_OPS_AGENT_SPACE is enabled.
 */
export const CUSTOM_ENABLE_OPS_AGENT_ROLES = process.env.CUSTOM_ENABLE_OPS_AGENT_ROLES != 'false';
/**
 * Pre-provisions the AWS Ops Agent space `pet-adoptions` and its account
 * association. Defaults to on. Set to the string 'false' to opt out.
 * Requires CUSTOM_ENABLE_OPS_AGENT_ROLES to be enabled.
 */
export const CUSTOM_ENABLE_OPS_AGENT_SPACE = process.env.CUSTOM_ENABLE_OPS_AGENT_SPACE != 'false';

/**
 * Pre-provisioned roles for the console wizards (Synthetics, custom-widget/EMF Lambda, RUM, Managed Grafana,
 * CloudWatch Investigations) and the EBS CSI add-on used by the Keycloak setup. On by default for the same
 * reason as the Omni flags: the hardened participant policy cannot create these roles. Set to 'false' to opt out.
 */
export const CUSTOM_ENABLE_PARTICIPANT_ROLES = process.env.CUSTOM_ENABLE_PARTICIPANT_ROLES != 'false';

/**
 * This section contains values that will affect the workshop deployment
 * based on the current status of the account where the workshop is being deployed
 */

export const AUTO_TRANSACTION_SEARCH_CONFIGURED = process.env.AUTO_TRANSACTION_SEARCH_CONFIGURED == 'true' || false;
/**
 * Deploys the Waggle AI agents on Bedrock AgentCore.
 * `ENABLE_PET_FOOD_AGENT` is the pre-rename name, still honored so an existing `.env` or stored
 * configuration parameter keeps working; drop that fallback once every environment is migrated.
 */
export const ENABLE_WAGGLE_AI_AGENTS =
    (process.env.ENABLE_WAGGLE_AI_AGENTS ?? process.env.ENABLE_PET_FOOD_AGENT) == 'true' || false;
export const AVAILABILITY_ZONES = process.env.AVAILABILITY_ZONES?.split(',') || undefined;
/** Enables OpenSearch components (collection, pipeline, and application) creation */
export const ENABLE_OPENSEARCH = process.env.ENABLE_OPENSEARCH == 'true' || false;

/** CodeConnection ARN for GitHub integration (optional) */
export const CODE_CONNECTION_ARN = process.env.CODE_CONNECTION_ARN || undefined;
export const CONFIG_PARAM_NAME = process.env.CONFIG_PARAM_NAME || undefined;
