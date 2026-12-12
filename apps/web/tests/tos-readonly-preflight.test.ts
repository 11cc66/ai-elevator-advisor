import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  runTosReadonlyPreflight,
  type TosReadonlyAclGrant,
  type TosReadonlyAclPermission,
  type TosReadonlyPreflightConfig,
  type TosReadonlyPublicAccessBlockResult,
  type TosReadonlySandboxClient,
  type TosReadonlySandboxClients,
} from "../scripts/provider-qualification/tos-readonly-preflight";
import {
  computeTosSandboxTargetDigest,
  type TosSandboxClientRole,
  type TosSandboxClientTarget,
} from "../scripts/provider-qualification/tos-sandbox-target";

const webRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const accountId = "fake-account-210000000001";
const region = "cn-beijing";
const bucket = "private-versioned-sandbox";
const prefix = "tos-sandbox-r1/run-readonly/";

function targetFor(
  role: TosSandboxClientRole,
  overrides: Partial<TosSandboxClientTarget> = {},
): TosSandboxClientTarget {
  return {
    providerKind: "VOLCENGINE_TOS",
    role,
    environment: "OFFLINE_REPLICA",
    accountId,
    region,
    bucket,
    prefix,
    ...overrides,
  };
}

function configFor(
  overrides: Partial<TosReadonlyPreflightConfig> = {},
): TosReadonlyPreflightConfig {
  const values = {
    authorizationRef: "sandbox-readonly-approval-2026-12-12",
    accountId,
    region,
    bucket,
    prefix,
    mode: "OFFLINE" as const,
    ...overrides,
  };
  return {
    ...values,
    authorizationTargetDigest:
      overrides.authorizationTargetDigest ??
      computeTosSandboxTargetDigest(values),
  };
}

class FakeReadonlyClient implements TosReadonlySandboxClient {
  target: TosSandboxClientTarget;
  targetReadCount = 0;
  cloudCalls: string[] = [];
  cloudInputs: Array<Record<string, unknown>> = [];
  mutationCalls = 0;
  headStatusCode = 200;
  bucketInfoStatusCode = 200;
  bucketType: "fns" | "hns" | null = "fns";
  bucketLocation: string | null = region;
  versioning: "Enabled" | "Suspended" | "Unversioned" =
    "Enabled";
  aclStatusCode = 200;
  aclGrants: TosReadonlyAclGrant[] = [
    {
      granteeType: "CanonicalUser",
      canned: null,
      permission: "FULL_CONTROL",
    },
  ];
  policyStatusCode = 404;
  policyErrorCode: string | null = "NoSuchBucketPolicy";
  policy: unknown | null = null;
  publicAccessBlock: TosReadonlyPublicAccessBlockResult = {
    status: "AVAILABLE",
    httpStatus: 200,
    source: "OFFICIAL_READ_API",
    settings: {
      blockPublicAcls: true,
      ignorePublicAcls: true,
      blockPublicPolicy: true,
      restrictPublicBuckets: true,
    },
  };
  inventoryStatusCode = 200;
  inventoryComplete = true;
  inventory = [] as Array<{
    key: string;
    versionId: string;
    isDeleteMarker: boolean;
  }>;
  targetGate: Promise<void> | null = null;
  onTargetStarted: (() => void) | null = null;

  constructor(readonly role: TosSandboxClientRole) {
    this.target = targetFor(role);
  }

  async getTarget(): Promise<TosSandboxClientTarget> {
    this.targetReadCount += 1;
    this.onTargetStarted?.();
    if (this.targetGate) {
      await this.targetGate;
    }
    return { ...this.target };
  }

  async headBucket(input: {
    bucket: string;
  }): Promise<{ statusCode: number }> {
    this.cloudCalls.push("headBucket");
    this.cloudInputs.push({ ...input });
    return { statusCode: this.headStatusCode };
  }

  async getBucketInfo(input: { bucket: string }) {
    this.cloudCalls.push("getBucketInfo");
    this.cloudInputs.push({ ...input });
    return {
      statusCode: this.bucketInfoStatusCode,
      type: this.bucketType,
      location: this.bucketLocation,
    };
  }

  async getBucketVersioning(input: {
    bucket: string;
  }): Promise<{
    status: "Enabled" | "Suspended" | "Unversioned";
  }> {
    this.cloudCalls.push("getBucketVersioning");
    this.cloudInputs.push({ ...input });
    return { status: this.versioning };
  }

  async getBucketAcl(input: { bucket: string }) {
    this.cloudCalls.push("getBucketAcl");
    this.cloudInputs.push({ ...input });
    return {
      statusCode: this.aclStatusCode,
      grants: this.aclGrants.map((grant) => ({ ...grant })),
    };
  }

  async getBucketPolicy(input: { bucket: string }) {
    this.cloudCalls.push("getBucketPolicy");
    this.cloudInputs.push({ ...input });
    return {
      statusCode: this.policyStatusCode,
      policy: this.policy,
      errorCode: this.policyErrorCode ?? undefined,
    };
  }

  async getPublicAccessBlock(input: {
    bucket: string;
  }): Promise<TosReadonlyPublicAccessBlockResult> {
    this.cloudCalls.push("getPublicAccessBlock");
    this.cloudInputs.push({ ...input });
    return this.publicAccessBlock;
  }

  async listObjectVersions(input: {
    prefix: string;
  }): Promise<{
    statusCode: number;
    isComplete: boolean;
    versions: Array<{
      key: string;
      versionId: string;
      isDeleteMarker: boolean;
    }>;
    errorCode?: string;
  }> {
    this.cloudCalls.push("listObjectVersions");
    this.cloudInputs.push({ ...input });
    return {
      statusCode: this.inventoryStatusCode,
      isComplete: this.inventoryComplete,
      versions: this.inventory.map((version) => ({
        ...version,
      })),
      errorCode:
        this.inventoryStatusCode === 200
          ? undefined
          : "AccessDenied",
    };
  }

  async forbiddenPut(): Promise<void> {
    this.mutationCalls += 1;
  }

  async forbiddenDeleteProbe(): Promise<void> {
    this.mutationCalls += 1;
  }
}

function fakeClients() {
  return {
    qualification: new FakeReadonlyClient("qualification"),
    web: new FakeReadonlyClient("web"),
    worker: new FakeReadonlyClient("worker"),
  };
}

function totalCloudCalls(clients: {
  qualification: FakeReadonlyClient;
  web: FakeReadonlyClient;
  worker: FakeReadonlyClient;
}): number {
  return (
    clients.qualification.cloudCalls.length +
    clients.web.cloudCalls.length +
    clients.worker.cloudCalls.length
  );
}

describe("TOS read-only sandbox preflight", () => {
  it("runs only approved read operations after target binding", async () => {
    const clients = fakeClients();
    const result = await runTosReadonlyPreflight({
      config: configFor(),
      clients,
    });

    expect(result.status).toBe("PASS");
    expect(result.configValidation.status).toBe("PASS");
    expect(result.targetBindings).toMatchObject({
      status: "PASS",
      reasons: [],
    });
    expect(
      result.targetBindings.clients.map((client) => ({
        role: client.role,
        matches: client.matches,
      })),
    ).toEqual([
      { role: "qualification", matches: true },
      { role: "web", matches: true },
      { role: "worker", matches: true },
    ]);
    expect(result.readonlyChecks).toMatchObject({
      status: "PASS",
      cloudOperationCount: 7,
      mutationCalls: 0,
      headBucket: {
        status: "PASS",
        httpStatus: 200,
      },
      bucketType: {
        status: "PASS",
        httpStatus: 200,
        observed: "fns",
        ordinary: true,
        regionMatches: true,
      },
      versioning: {
        status: "PASS",
        observed: "Enabled",
      },
      bucketAcl: {
        status: "PASS",
        httpStatus: 200,
        isPrivate: true,
        publicGrantCount: 0,
        unknownGrantCount: 0,
      },
      bucketPolicy: {
        status: "PASS",
        httpStatus: 404,
        policyPresent: false,
        statementCount: 0,
        publicAccess: "NONE",
      },
      publicAccessBlock: {
        status: "PASS",
        source: "OFFICIAL_READ_API",
        allBlocked: true,
      },
      publicAccess: {
        status: "PASS",
        observed: "PRIVATE",
      },
      dedicatedPrefix: {
        status: "PASS",
        inventoryComplete: true,
        objectVersionCount: 0,
        deleteMarkerCount: 0,
        empty: true,
      },
    });
    expect(
      result.readonlyChecks.cloudOperationsAttempted,
    ).toEqual([
      "headBucket",
      "getBucketInfo",
      "getBucketVersioning",
      "getBucketAcl",
      "getBucketPolicy",
      "getPublicAccessBlock",
      "listObjectVersions",
    ]);
    expect(totalCloudCalls(clients)).toBe(7);
    expect(
      clients.qualification.mutationCalls +
        clients.web.mutationCalls +
        clients.worker.mutationCalls,
    ).toBe(0);
    expect(result.sandboxState).toEqual({
      realSandbox: "NOT_RUN",
      realProviderQualification: "NOT_VERIFIED",
      productionAdmission: "OBJECT_STORAGE_REQUIRED",
    });
  });

  it("accepts only exact 404 NoSuchBucketPolicy as absent policy", async () => {
    const clients = fakeClients();
    clients.qualification.policyStatusCode = 404;
    clients.qualification.policyErrorCode =
      "NoSuchBucketPolicy";
    clients.qualification.policy = null;

    const result = await runTosReadonlyPreflight({
      config: configFor(),
      clients,
    });

    expect(result.status).toBe("PASS");
    expect(result.readonlyChecks.bucketPolicy).toMatchObject({
      status: "PASS",
      httpStatus: 404,
      policyPresent: false,
      statementCount: 0,
      publicAccess: "NONE",
    });
  });

  it.each([
    {
      label: "NoSuchBucket",
      errorCode: "NoSuchBucket",
      policy: null,
    },
    {
      label: "bare 404",
      errorCode: null,
      policy: null,
    },
    {
      label: "other reason code",
      errorCode: "InvalidArgument",
      policy: null,
    },
    {
      label: "conflicting policy payload",
      errorCode: "NoSuchBucketPolicy",
      policy: { Statement: [] },
    },
  ])(
    "keeps a 404 policy response UNKNOWN for $label",
    async ({ errorCode, policy }) => {
      const clients = fakeClients();
      clients.qualification.policyStatusCode = 404;
      clients.qualification.policyErrorCode = errorCode;
      clients.qualification.policy = policy;

      const result = await runTosReadonlyPreflight({
        config: configFor(),
        clients,
      });

      expect(result.status).toBe("FAIL");
      expect(result.readonlyChecks.bucketPolicy).toMatchObject({
        status: "FAIL",
        httpStatus: 404,
        policyPresent: null,
        statementCount: null,
        publicAccess: "UNKNOWN",
      });
      expect(result.readonlyChecks.reasons).toContain(
        "BUCKET_POLICY_MISSING_EVIDENCE_UNKNOWN",
      );
      expect(result.readonlyChecks.publicAccess.observed).toBe(
        "UNKNOWN",
      );
    },
  );

  it("rejects missing configuration before target reads or cloud calls", async () => {
    const clients = fakeClients();
    const result = await runTosReadonlyPreflight({
      config: configFor({
        authorizationRef: "",
        authorizationTargetDigest: "",
        accountId: "",
        region: "",
        bucket: "",
        prefix: "",
      }),
      clients,
    });

    expect(result.status).toBe("FAIL");
    expect(result.configValidation.reasons).toEqual(
      expect.arrayContaining([
        "AUTHORIZATION_REF_MISSING",
        "AUTHORIZATION_TARGET_DIGEST_MISSING",
        "ACCOUNT_ID_MISSING",
        "REGION_MISSING",
        "BUCKET_MISSING",
        "PREFIX_MISSING",
      ]),
    );
    expect(
      clients.qualification.targetReadCount +
        clients.web.targetReadCount +
        clients.worker.targetReadCount,
    ).toBe(0);
    expect(totalCloudCalls(clients)).toBe(0);
  });

  it("rejects an authorization target mismatch before any client method", async () => {
    const clients = fakeClients();
    const result = await runTosReadonlyPreflight({
      config: configFor({
        authorizationTargetDigest: "0000000000000000",
      }),
      clients,
    });

    expect(result.configValidation.reasons).toContain(
      "AUTHORIZATION_TARGET_MISMATCH",
    );
    expect(
      clients.qualification.targetReadCount +
        clients.web.targetReadCount +
        clients.worker.targetReadCount,
    ).toBe(0);
    expect(totalCloudCalls(clients)).toBe(0);
  });

  it.each([
    {
      label: "shared root",
      prefix: "tos-sandbox-r1/",
      reason: "PREFIX_RUN_ID_MISSING",
    },
    {
      label: "empty run id",
      prefix: "tos-sandbox-r1//",
      reason: "PREFIX_RUN_ID_MISSING",
    },
    {
      label: "nested path",
      prefix: "tos-sandbox-r1/run/extra/",
      reason: "PREFIX_SHAPE_INVALID",
    },
    {
      label: "parent traversal",
      prefix: "tos-sandbox-r1/../run/",
      reason: "PREFIX_UNSAFE",
    },
    {
      label: "backslash",
      prefix: "tos-sandbox-r1/run\\id/",
      reason: "PREFIX_UNSAFE",
    },
  ])(
    "rejects $label before any client call",
    async ({ prefix: rejectedPrefix, reason }) => {
      const clients = fakeClients();
      const result = await runTosReadonlyPreflight({
        config: configFor({
          prefix: rejectedPrefix,
        }),
        clients,
      });

      expect(result.status).toBe("FAIL");
      expect(result.configValidation.reasons).toContain(
        reason,
      );
      expect(
        clients.qualification.targetReadCount +
          clients.web.targetReadCount +
          clients.worker.targetReadCount,
      ).toBe(0);
      expect(totalCloudCalls(clients)).toBe(0);
    },
  );

  it.each([
    {
      role: "web" as const,
      field: "bucket" as const,
      reason: "WEB_TARGET_BUCKET_MISMATCH",
    },
    {
      role: "worker" as const,
      field: "accountId" as const,
      reason: "WORKER_TARGET_ACCOUNT_MISMATCH",
    },
    {
      role: "qualification" as const,
      field: "region" as const,
      reason: "QUALIFICATION_TARGET_REGION_MISMATCH",
    },
    {
      role: "web" as const,
      field: "prefix" as const,
      reason: "WEB_TARGET_PREFIX_MISMATCH",
    },
  ])(
    "rejects $role target mismatch before cloud calls",
    async ({ role, field, reason }) => {
      const clients = fakeClients();
      clients[role].target = {
        ...clients[role].target,
        [field]: "unexpected-observed-target",
      };

      const result = await runTosReadonlyPreflight({
        config: configFor(),
        clients,
      });

      expect(result.status).toBe("FAIL");
      expect(result.targetBindings.reasons).toContain(reason);
      expect(totalCloudCalls(clients)).toBe(0);
    },
  );

  it("rejects malformed target fields before cloud calls", async () => {
    const clients = fakeClients();
    clients.worker.getTarget = async () =>
      ({
        ...targetFor("worker"),
        accountId: null,
      }) as unknown as TosSandboxClientTarget;

    const result = await runTosReadonlyPreflight({
      config: configFor(),
      clients,
    });

    expect(result.status).toBe("FAIL");
    expect(result.targetBindings.reasons).toContain(
      "WORKER_TARGET_ACCOUNTID_INVALID",
    );
    expect(totalCloudCalls(clients)).toBe(0);
  });

  it("freezes config and client binding before the first async call", async () => {
    const clients = fakeClients();
    const replacementClients = fakeClients();
    const originalQualification = clients.qualification;
    const config = configFor();
    const originalTargetDigest =
      config.authorizationTargetDigest;
    let releaseTarget!: () => void;
    let markTargetStarted!: () => void;
    const targetStarted = new Promise<void>((resolve) => {
      markTargetStarted = resolve;
    });
    clients.qualification.targetGate = new Promise<void>(
      (resolve) => {
        releaseTarget = resolve;
      },
    );
    clients.qualification.onTargetStarted = markTargetStarted;

    const run = runTosReadonlyPreflight({
      config,
      clients,
    });
    await targetStarted;

    config.accountId = "mutated-account";
    config.region = "cn-shanghai";
    config.bucket = "mutated-bucket";
    config.prefix = "tos-sandbox-r1/mutated-run/";
    config.authorizationTargetDigest =
      "0000000000000000";
    clients.qualification = replacementClients.qualification;
    clients.web = replacementClients.web;
    clients.worker = replacementClients.worker;
    releaseTarget();

    const result = await run;

    expect(result.status).toBe("PASS");
    expect(result.targetDigest).toBe(originalTargetDigest);
    expect(result.authorizationRefDigest).toBeTruthy();
    expect(
      result.targetBindings.clients.every(
        (binding) =>
          binding.matches &&
          binding.targetDigest === originalTargetDigest,
      ),
    ).toBe(true);
    expect(originalQualification.cloudInputs).toEqual([
      { bucket },
      { bucket },
      { bucket },
      { bucket },
      { bucket },
      { bucket },
      { prefix },
    ]);
    expect(totalCloudCalls(replacementClients)).toBe(0);
    expect(
      replacementClients.qualification.targetReadCount +
        replacementClients.web.targetReadCount +
        replacementClients.worker.targetReadCount,
    ).toBe(0);
  });

  it.each([
    {
      configure: (client: FakeReadonlyClient) => {
        client.versioning = "Suspended";
      },
      reason: "VERSIONING_NOT_ENABLED",
    },
    {
      configure: (client: FakeReadonlyClient) => {
        client.aclGrants = [
          {
            granteeType: "Group",
            canned: "AllUsers",
            permission: "READ",
          },
        ];
      },
      reason: "BUCKET_ACL_PUBLIC_ACCESS",
    },
    {
      configure: (client: FakeReadonlyClient) => {
        client.aclStatusCode = 403;
      },
      reason: "BUCKET_ACL_ACCESS_DENIED",
    },
    {
      configure: (client: FakeReadonlyClient) => {
        client.aclGrants = [];
      },
      reason: "BUCKET_ACL_EVIDENCE_MISSING",
    },
    {
      configure: (client: FakeReadonlyClient) => {
        client.bucketType = "hns";
      },
      reason: "BUCKET_TYPE_NOT_FLAT",
    },
    {
      configure: (client: FakeReadonlyClient) => {
        client.bucketLocation = "cn-shanghai";
      },
      reason: "BUCKET_INFO_REGION_MISMATCH",
    },
    {
      configure: (client: FakeReadonlyClient) => {
        client.policyStatusCode = 403;
      },
      reason: "BUCKET_POLICY_ACCESS_DENIED",
    },
    {
      configure: (client: FakeReadonlyClient) => {
        client.policyStatusCode = 200;
        client.policy = {
          Statement: [
            {
              Effect: "Allow",
              Principal: ["*"],
              Action: ["tos:GetObject"],
              Condition: {
                StringEquals: {
                  "tos:SourceIp": "203.0.113.10/32",
                },
              },
            },
          ],
        };
      },
      reason: "BUCKET_POLICY_PUBLIC_ACCESS_UNKNOWN",
    },
    {
      configure: (client: FakeReadonlyClient) => {
        client.publicAccessBlock = {
          status: "UNKNOWN",
          httpStatus: null,
        };
      },
      reason: "PUBLIC_ACCESS_STATE_UNKNOWN",
    },
    {
      configure: (client: FakeReadonlyClient) => {
        client.publicAccessBlock = {
          status: "AVAILABLE",
          httpStatus: 200,
          source: "OFFICIAL_READ_API",
          settings: {
            blockPublicAcls: true,
            ignorePublicAcls: true,
            blockPublicPolicy: false,
            restrictPublicBuckets: true,
          },
        };
      },
      reason: "PUBLIC_ACCESS_PROTECTION_INCOMPLETE",
    },
    {
      configure: (client: FakeReadonlyClient) => {
        client.inventoryStatusCode = 403;
      },
      reason: "PREFIX_INVENTORY_UNAVAILABLE",
    },
    {
      configure: (client: FakeReadonlyClient) => {
        client.inventoryComplete = false;
      },
      reason: "PREFIX_INVENTORY_INCOMPLETE",
    },
    {
      configure: (client: FakeReadonlyClient) => {
        client.inventory = [
          {
            key: `${prefix}existing.pdf`,
            versionId: "VERSION-1",
            isDeleteMarker: false,
          },
        ];
      },
      reason: "PREFIX_NOT_EMPTY",
    },
    {
      configure: (client: FakeReadonlyClient) => {
        client.inventory = [
          {
            key: "outside-prefix/object.pdf",
            versionId: "VERSION-1",
            isDeleteMarker: false,
          },
        ];
      },
      reason: "PREFIX_INVENTORY_OUT_OF_SCOPE",
    },
  ])(
    "fails read-only readiness for $reason",
    async ({ configure, reason }) => {
      const clients = fakeClients();
      configure(clients.qualification);

      const result = await runTosReadonlyPreflight({
        config: configFor(),
        clients,
      });

      expect(result.status).toBe("FAIL");
      expect(result.readonlyChecks.reasons).toContain(reason);
      expect(result.readonlyChecks.mutationCalls).toBe(0);
    },
  );

  it("accepts an official fixed-principal private bucket policy", async () => {
    const clients = fakeClients();
    clients.qualification.policyStatusCode = 200;
    clients.qualification.policy = JSON.stringify({
      Version: "1.0",
      Statement: [
        {
          Effect: "Allow",
          Principal: ["210004000001/testuser"],
          Action: ["tos:GetObject"],
          Resource: [
            "trn:tos:::private-versioned-sandbox/*",
          ],
        },
      ],
    });

    const result = await runTosReadonlyPreflight({
      config: configFor(),
      clients,
    });

    expect(result.status).toBe("PASS");
    expect(result.readonlyChecks.bucketPolicy).toMatchObject({
      status: "PASS",
      publicAccess: "NONE",
      policyPresent: true,
      statementCount: 1,
    });
    expect(result.readonlyChecks.publicAccess.observed).toBe(
      "PRIVATE",
    );
  });

  it.each([
    { label: "missing", principal: Symbol("missing") },
    { label: "null", principal: null },
    { label: "empty array", principal: [] },
    { label: "single unverified string", principal: "*" },
    { label: "malformed fixed subject", principal: ["user@example"] },
    { label: "object principal", principal: { AWS: ["*"] } },
  ])(
    "keeps an Allow policy principal UNKNOWN for $label",
    async ({ principal }) => {
      const clients = fakeClients();
      const statement: Record<string, unknown> = {
        Effect: "Allow",
        Action: ["tos:GetObject"],
        Resource: [
          "trn:tos:::private-versioned-sandbox/*",
        ],
      };
      if (typeof principal !== "symbol") {
        statement.Principal = principal;
      }
      clients.qualification.policyStatusCode = 200;
      clients.qualification.policy = {
        Version: "1.0",
        Statement: [statement],
      };

      const result = await runTosReadonlyPreflight({
        config: configFor(),
        clients,
      });

      expect(result.status).toBe("FAIL");
      expect(result.readonlyChecks.bucketPolicy).toMatchObject({
        status: "FAIL",
        publicAccess: "UNKNOWN",
      });
      expect(result.readonlyChecks.reasons).toContain(
        "BUCKET_POLICY_PUBLIC_ACCESS_UNKNOWN",
      );
      expect(result.readonlyChecks.publicAccess.observed).toBe(
        "UNKNOWN",
      );
    },
  );

  it.each([
    "READ",
    "READ_NON_LIST",
    "WRITE",
    "READ_ACP",
    "WRITE_ACP",
    "FULL_CONTROL",
  ] satisfies TosReadonlyAclPermission[])(
    "accepts official ACL permission %s",
    async (permission) => {
      const clients = fakeClients();
      clients.qualification.aclGrants = [
        {
          granteeType: "CanonicalUser",
          canned: null,
          permission,
        },
      ];

      const result = await runTosReadonlyPreflight({
        config: configFor(),
        clients,
      });

      expect(result.status).toBe("PASS");
      expect(result.readonlyChecks.bucketAcl).toMatchObject({
        status: "PASS",
        isPrivate: true,
        publicGrantCount: 0,
        unknownGrantCount: 0,
      });
    },
  );

  it.each([
    { label: "missing", permission: Symbol("missing") },
    { label: "null", permission: null },
    { label: "lowercase", permission: "read" },
    { label: "unrecognized", permission: "OWNER" },
  ])(
    "keeps an ACL permission UNKNOWN when $label",
    async ({ permission }) => {
      const clients = fakeClients();
      const grant: Record<string, unknown> = {
        granteeType: "CanonicalUser",
        canned: null,
      };
      if (typeof permission !== "symbol") {
        grant.permission = permission;
      }
      clients.qualification.aclGrants = [
        grant as unknown as TosReadonlyAclGrant,
      ];

      const result = await runTosReadonlyPreflight({
        config: configFor(),
        clients,
      });

      expect(result.status).toBe("FAIL");
      expect(result.readonlyChecks.bucketAcl).toMatchObject({
        status: "FAIL",
        isPrivate: null,
        publicGrantCount: 0,
        unknownGrantCount: 1,
      });
      expect(result.readonlyChecks.reasons).toContain(
        "BUCKET_ACL_PUBLIC_ACCESS_UNKNOWN",
      );
      expect(result.readonlyChecks.publicAccess.observed).toBe(
        "UNKNOWN",
      );
    },
  );

  it("rejects private ACL combined with a public bucket policy", async () => {
    const clients = fakeClients();
    clients.qualification.policyStatusCode = 200;
    clients.qualification.policy = JSON.stringify({
      Version: "1.0",
      Statement: [
        {
          Effect: "Allow",
          Principal: ["*"],
          Action: ["tos:GetObject"],
          Resource: [
            "trn:tos:::private-versioned-sandbox",
            "trn:tos:::private-versioned-sandbox/*",
          ],
        },
      ],
    });

    const result = await runTosReadonlyPreflight({
      config: configFor(),
      clients,
    });

    expect(result.readonlyChecks.bucketAcl.status).toBe(
      "PASS",
    );
    expect(result.readonlyChecks.bucketAcl.publicGrantCount).toBe(
      0,
    );
    expect(result.readonlyChecks.bucketPolicy).toMatchObject({
      status: "FAIL",
      httpStatus: 200,
      policyPresent: true,
      statementCount: 1,
      publicAccess: "PRESENT",
    });
    expect(result.readonlyChecks.publicAccess).toEqual({
      status: "FAIL",
      observed: "PUBLIC",
    });
    expect(result.readonlyChecks.reasons).toContain(
      "BUCKET_POLICY_PUBLIC_ACCESS",
    );
    expect(result.status).toBe("FAIL");
  });

  it("redacts target identifiers and fake credentials", async () => {
    const fakeCredential = "fake-access-key-never-print";
    const clients = fakeClients();
    const result = await runTosReadonlyPreflight({
      config: configFor({
        authorizationRef: fakeCredential,
      }),
      clients,
    });
    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain(fakeCredential);
    expect(serialized).not.toContain(accountId);
    expect(serialized).not.toContain(bucket);
    expect(serialized).not.toContain(prefix);
    expect(result.secretPolicy).toEqual({
      credentialsLoaded: false,
      credentialsStored: false,
      rawIdentifiersStored: false,
    });
  });

  it("uses a loopback-only HTTP replica with fake credentials", async () => {
    const requests: Array<{
      method: string;
      url: string;
      authorization: string | undefined;
    }> = [];
    const server = createServer((request, response) => {
      requests.push({
        method: request.method ?? "",
        url: request.url ?? "",
        authorization: request.headers.authorization,
      });
      response.setHeader("content-type", "application/json");
      if (request.method === "HEAD" && request.url === "/bucket") {
        response.statusCode = 200;
        response.end();
        return;
      }
      if (request.url?.startsWith("/bucket-info")) {
        response.end(
          JSON.stringify({
            statusCode: 200,
            type: "fns",
            location: region,
          }),
        );
        return;
      }
      if (request.url?.startsWith("/versioning")) {
        response.end(JSON.stringify({ status: "Enabled" }));
        return;
      }
      if (request.url?.startsWith("/acl")) {
        response.end(
          JSON.stringify({
            statusCode: 200,
            grants: [
              {
                granteeType: "CanonicalUser",
                canned: null,
                permission: "FULL_CONTROL",
              },
            ],
          }),
        );
        return;
      }
      if (request.url?.startsWith("/policy")) {
        response.statusCode = 404;
        response.end(
          JSON.stringify({
            statusCode: 404,
            policy: null,
            errorCode: "NoSuchBucketPolicy",
          }),
        );
        return;
      }
      if (request.url?.startsWith("/public-access-block")) {
        response.end(
          JSON.stringify({
            status: "AVAILABLE",
            httpStatus: 200,
            source: "OFFICIAL_READ_API",
            settings: {
              blockPublicAcls: true,
              ignorePublicAcls: true,
              blockPublicPolicy: true,
              restrictPublicBuckets: true,
            },
          }),
        );
        return;
      }
      if (request.url?.startsWith("/versions")) {
        response.end(
          JSON.stringify({
            statusCode: 200,
            isComplete: true,
            versions: [],
          }),
        );
        return;
      }
      response.statusCode = 404;
      response.end(JSON.stringify({ errorCode: "NotFound" }));
    });
    const sockets = new Set<import("node:net").Socket>();
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("LOOPBACK_ADDRESS_UNAVAILABLE");
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const fakeCredential = "sandbox-fake-credential";

    class LoopbackClient implements TosReadonlySandboxClient {
      private readonly target: TosSandboxClientTarget;

      constructor(readonly role: TosSandboxClientRole) {
        this.target = targetFor(role);
      }

      async getTarget(): Promise<TosSandboxClientTarget> {
        return { ...this.target };
      }

      private async request(
        pathname: string,
        method = "GET",
      ): Promise<Response> {
        return fetch(`${baseUrl}${pathname}`, {
          method,
          headers: {
            authorization: `Bearer ${fakeCredential}`,
          },
          redirect: "error",
        });
      }

      async headBucket(): Promise<{ statusCode: number }> {
        const response = await this.request("/bucket", "HEAD");
        return { statusCode: response.status };
      }

      async getBucketInfo(): Promise<{
        statusCode: number;
        type: "fns" | "hns" | null;
        location: string | null;
      }> {
        const response = await this.request("/bucket-info");
        return (await response.json()) as {
          statusCode: number;
          type: "fns" | "hns" | null;
          location: string | null;
        };
      }

      async getBucketVersioning(): Promise<{
        status: "Enabled" | "Suspended" | "Unversioned";
      }> {
        const response = await this.request("/versioning");
        return (await response.json()) as {
          status: "Enabled" | "Suspended" | "Unversioned";
        };
      }

      async getBucketAcl(): Promise<{
        statusCode: number;
        grants: TosReadonlyAclGrant[];
      }> {
        const response = await this.request("/acl");
        return (await response.json()) as {
          statusCode: number;
          grants: TosReadonlyAclGrant[];
        };
      }

      async getBucketPolicy(): Promise<{
        statusCode: number;
        policy: unknown | null;
        errorCode?: string;
      }> {
        const response = await this.request("/policy");
        return (await response.json()) as {
          statusCode: number;
          policy: unknown | null;
          errorCode?: string;
        };
      }

      async getPublicAccessBlock(): Promise<TosReadonlyPublicAccessBlockResult> {
        const response =
          await this.request("/public-access-block");
        return (await response.json()) as TosReadonlyPublicAccessBlockResult;
      }

      async listObjectVersions(input: {
        prefix: string;
      }): Promise<{
        statusCode: number;
        isComplete: boolean;
        versions: Array<{
          key: string;
          versionId: string;
          isDeleteMarker: boolean;
        }>;
      }> {
        const response = await this.request(
          `/versions?prefix=${encodeURIComponent(input.prefix)}`,
        );
        return (await response.json()) as {
          statusCode: number;
          isComplete: boolean;
          versions: Array<{
            key: string;
            versionId: string;
            isDeleteMarker: boolean;
          }>;
        };
      }
    }

    try {
      const result = await runTosReadonlyPreflight({
        config: configFor(),
        clients: {
          qualification: new LoopbackClient("qualification"),
          web: new LoopbackClient("web"),
          worker: new LoopbackClient("worker"),
        },
      });

      expect(result.status).toBe("PASS");
      expect(result.readonlyChecks.cloudOperationCount).toBe(7);
      expect(requests).toHaveLength(7);
      expect(
        requests.every(
          (request) =>
            request.authorization ===
            `Bearer ${fakeCredential}`,
        ),
      ).toBe(true);
      expect(
        requests.every(
          (request) =>
            new URL(baseUrl + request.url).hostname ===
            "127.0.0.1",
        ),
      ).toBe(true);
      expect(
        requests.every(
          (request) =>
            request.method === "GET" ||
            request.method === "HEAD",
        ),
      ).toBe(true);
    } finally {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
      });
    }
  });
});

describe("TOS read-only preflight CLI", () => {
  function runCli(args: string[]) {
    return spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/provider-qualification/tos-readonly-preflight-cli.ts",
        ...args,
      ],
      {
        cwd: webRoot,
        encoding: "utf8",
        env: process.env,
      },
    );
  }

  it("prints NOT_RUN with zero network calls in default mode", () => {
    const result = runCli([]);
    const output = JSON.parse(
      result.stdout.trim().split(/\r?\n/).at(-1) ?? "{}",
    ) as Record<string, unknown>;

    expect(result.status).toBe(0);
    expect(output).toMatchObject({
      status: "NOT_RUN",
      mode: "OFFLINE",
      networkCalls: 0,
      realSandbox: "NOT_RUN",
      productionAdmission: "OBJECT_STORAGE_REQUIRED",
    });
  });

  it("prints NOT_RUN with exit 2 when online clients are not injected", () => {
    const result = runCli(["--online"]);
    const output = JSON.parse(
      result.stdout.trim().split(/\r?\n/).at(-1) ?? "{}",
    ) as Record<string, unknown>;

    expect(result.status).toBe(2);
    expect(output).toMatchObject({
      status: "NOT_RUN",
      mode: "SANDBOX",
      reason: "READONLY_CLIENTS_NOT_INJECTED",
      networkCalls: 0,
      realSandbox: "NOT_RUN",
      productionAdmission: "OBJECT_STORAGE_REQUIRED",
    });
  });
});
