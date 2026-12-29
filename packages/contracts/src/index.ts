import { z } from "zod";

export * from "./document-extraction.js";

export const healthStatusSchema = z.enum(["ok", "degraded"]);

export const healthCheckSchema = z.object({
  status: healthStatusSchema,
  service: z.literal("web"),
  timestamp: z.string().datetime({ offset: true }),
  durationMs: z.number().int().nonnegative(),
  checks: z.object({
    database: z.enum(["ok", "unavailable"]),
  }),
});

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    requestId: z.string().min(1),
    timestamp: z.string().datetime({ offset: true }),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});

export type HealthStatus = z.infer<typeof healthStatusSchema>;
export type HealthCheck = z.infer<typeof healthCheckSchema>;
export type ApiError = z.infer<typeof apiErrorSchema>;

export const loginCredentialsSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, "账号至少需要 3 个字符")
    .max(64, "账号不能超过 64 个字符")
    .regex(/^[A-Za-z0-9_]+$/, "账号只能包含字母、数字和下划线"),
  password: z.string().min(1, "请输入密码").max(128, "密码长度无效"),
});

export const createCustomerSchema = z.object({
  organizationName: z
    .string()
    .trim()
    .min(1, "请输入客户名称")
    .max(160, "客户名称不能超过 160 个字符"),
  contactName: z
    .string()
    .trim()
    .min(1, "请输入联系人")
    .max(120, "联系人不能超过 120 个字符"),
  contactPhone: z
    .string()
    .trim()
    .max(40, "联系电话不能超过 40 个字符")
    .optional()
    .transform((value) => value || undefined),
});

export const createProjectSchema = z.object({
  customerId: z.string().min(1, "请选择客户"),
  name: z
    .string()
    .trim()
    .min(1, "请输入项目名称")
    .max(160, "项目名称不能超过 160 个字符"),
  address: z
    .string()
    .trim()
    .min(1, "请输入项目地址")
    .max(300, "项目地址不能超过 300 个字符"),
  projectType: z.enum([
    "OLD_BUILDING_ELEVATOR",
    "OLD_BUILDING_ADDITION",
    "EXISTING_ELEVATOR_RENOVATION",
    "NEW_BUILDING_INSTALLATION",
  ]),
});

export const createBuildingSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "请输入建筑名称")
    .max(160, "建筑名称不能超过 160 个字符"),
  usageType: z
    .string()
    .trim()
    .max(80, "建筑用途不能超过 80 个字符")
    .optional()
    .transform((value) => value || undefined),
  addressDetail: z
    .string()
    .trim()
    .max(300, "建筑地址不能超过 300 个字符")
    .optional()
    .transform((value) => value || undefined),
});

export const createInstallationUnitSchema = z.object({
  intendedLocation: z
    .string()
    .trim()
    .max(200, "拟安装位置不能超过 200 个字符")
    .optional()
    .transform((value) => value || undefined),
});

export const idSchema = z.string().min(1);

export const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024;

// An unsupported purpose must never be silently discarded during an upload.
export const uploadIntentSchema = z.strictObject({
  displayName: z
    .string()
    .trim()
    .min(1, "请输入文件名称")
    .max(255, "文件名称不能超过 255 个字符"),
  originalFilename: z
    .string()
    .trim()
    .min(1, "缺少原始文件名")
    .max(255, "原始文件名不能超过 255 个字符"),
  declaredMimeType: z.enum([
    "application/pdf",
    "image/jpeg",
    "image/png",
  ]),
  declaredSizeBytes: z
    .number()
    .int()
    .positive()
    .max(MAX_FILE_SIZE_BYTES, "文件不能超过 20 MiB"),
  buildingId: z
    .string()
    .trim()
    .optional()
    .transform((value) => value || undefined),
  installationUnitId: z
    .string()
    .trim()
    .optional()
    .transform((value) => value || undefined),
  existingFileId: z
    .string()
    .trim()
    .optional()
    .transform((value) => value || undefined),
});

export type LoginCredentials = z.infer<typeof loginCredentialsSchema>;
export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;
export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type CreateBuildingInput = z.infer<typeof createBuildingSchema>;
export type CreateInstallationUnitInput = z.infer<
  typeof createInstallationUnitSchema
>;
export type UploadIntentInput = z.infer<typeof uploadIntentSchema>;

export const fieldReviewActionSchema = z.enum([
  "CONFIRM",
  "CORRECT",
  "REJECT",
]);

export const fieldReviewInputSchema = z
  .object({
    action: fieldReviewActionSchema,
    correctedRawValue: z.json().optional(),
    note: z
      .string()
      .trim()
      .max(1_000, "备注不能超过 1000 个字符")
      .optional()
      .transform((value) => value || undefined)
      .optional(),
    expectedReviewSequence: z
      .number()
      .int()
      .min(0, "识别字段历史序号无效"),
  })
  .superRefine((value, context) => {
    if (
      value.action === "CORRECT" &&
      (value.correctedRawValue === undefined ||
        value.correctedRawValue === null)
    ) {
      context.addIssue({
        code: "custom",
        path: ["correctedRawValue"],
        message: "更正字段时必须提供修正值",
      });
    }

    if (
      value.action !== "CORRECT" &&
      value.correctedRawValue !== undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["correctedRawValue"],
        message: "只有更正操作可以提交修正值",
      });
    }
  });

export type FieldReviewAction = z.infer<
  typeof fieldReviewActionSchema
>;
export type FieldReviewInput = z.infer<
  typeof fieldReviewInputSchema
>;

export const documentDiffManualReviewStatusSchema = z.enum([
  "REVIEWED",
  "FOLLOW_UP_REQUIRED",
]);

export const documentDiffManualReviewInputSchema = z
  .object({
    baselineExtractionId: z.string().trim().min(1).max(128),
    comparisonExtractionId: z.string().trim().min(1).max(128),
    fieldKey: z.string().trim().min(1).max(100),
    reviewStatus: documentDiffManualReviewStatusSchema,
    note: z
      .string()
      .trim()
      .max(4_000, "核对备注不能超过 4000 个字符")
      .optional()
      .transform((value) => value || undefined),
    expectedRevision: z
      .number()
      .int()
      .min(0, "人工核对修订序号无效"),
  })
  .strict()
  .refine(
    (value) =>
      value.baselineExtractionId !== value.comparisonExtractionId,
    {
      path: ["comparisonExtractionId"],
      message: "基准和对照识别版本必须不同",
    },
  );

export type DocumentDiffManualReviewStatus = z.infer<
  typeof documentDiffManualReviewStatusSchema
>;
export type DocumentDiffManualReviewInput = z.infer<
  typeof documentDiffManualReviewInputSchema
>;

export const FILE_RECOGNITION_QUEUE = "file-recognition";
export const FILE_MAINTENANCE_QUEUE = "file-maintenance";

export const TEST_DATABASE_NAME = "elevator_advisor_test";
export const TEST_DATABASE_ROLE = "elevator_test_app";

export function isStrictTestRuntime(input: {
  nodeEnvironment: string | undefined;
  fileAccessMode: "enforce" | "test";
  databaseName: string;
  databaseRole: string;
}): boolean {
  return (
    input.nodeEnvironment === "test" &&
    input.fileAccessMode === "test" &&
    input.databaseName === TEST_DATABASE_NAME &&
    input.databaseRole === TEST_DATABASE_ROLE
  );
}

export function isVerifiedTestRuntime(input: {
  nodeEnvironment: string | undefined;
  fileAccessMode: "enforce" | "test";
  databaseName: string;
  databaseRole: string;
  databaseMarker: unknown;
  expectedDatabaseMarker: string | undefined;
}): boolean {
  return (
    isStrictTestRuntime(input) &&
    typeof input.expectedDatabaseMarker === "string" &&
    input.expectedDatabaseMarker.length > 0 &&
    input.databaseMarker === input.expectedDatabaseMarker
  );
}

export const FILE_PROCESSING_RETRY_DEFAULTS = {
  maxAttempts: 3,
  retryDelaySeconds: 5,
  retryDelayMaxSeconds: 60,
  jobExpireSeconds: 180,
} as const;

export interface FileProcessingRetryPolicy {
  maxAttempts: number;
  retryDelaySeconds: number;
  retryDelayMaxSeconds: number;
  jobExpireSeconds: number;
}

export function buildFileProcessingRetryOptions(
  policy: FileProcessingRetryPolicy,
) {
  const maxAttempts = Math.max(1, Math.floor(policy.maxAttempts));
  const retryDelaySeconds = Math.max(
    1,
    Math.floor(policy.retryDelaySeconds),
  );
  const retryDelayMaxSeconds = Math.max(
    retryDelaySeconds,
    Math.floor(policy.retryDelayMaxSeconds),
  );

  return {
    retryLimit: Math.max(0, maxAttempts - 1),
    retryDelay: retryDelaySeconds,
    retryBackoff: true,
    retryDelayMax: retryDelayMaxSeconds,
    expireInSeconds: Math.max(
      1,
      Math.floor(policy.jobExpireSeconds),
    ),
  };
}

export const fileRecognitionJobSchema = z.object({
  extractionId: z.string().min(1),
  fileVersionId: z.string().min(1),
  requestedByUserId: z.string().min(1),
  trigger: z.literal("UPLOAD"),
});

export type FileRecognitionJob = z.infer<
  typeof fileRecognitionJobSchema
>;

export const installationScenarioSchema = z.enum([
  "OLD_BUILDING_ADDITION",
  "EXISTING_ELEVATOR_RENOVATION",
  "NEW_BUILDING_INSTALLATION",
]);

export const advisorProviderKindSchema = z.enum([
  "MOCK",
  "REAL_PROVIDER",
]);

export const advisorMessageRoleSchema = z.enum([
  "USER",
  "ASSISTANT",
  "SYSTEM",
]);

export const requirementFieldKeys = [
  "buildingUse",
  "buildingType",
  "installationScenario",
  "floorCount",
  "stopCount",
  "floorHeight",
  "buildingHeight",
  "shaftWidthMm",
  "shaftDepthMm",
  "pitDepthMm",
  "overheadMm",
  "budgetMin",
  "budgetMax",
  "externalInstallationAllowed",
  "wheelchairAccessRequired",
  "buildingDescription",
  "siteConditions",
  "drawingStatus",
  "existingElevatorDescription",
  "renovationGoal",
] as const;

export const requirementFieldKeySchema = z.enum(requirementFieldKeys);

export const clearableRequirementFieldKeys = requirementFieldKeys.filter(
  (key) => key !== "installationScenario",
);

export const clearableRequirementFieldKeySchema = z.enum(
  clearableRequirementFieldKeys,
);

export const requirementMissingFieldKeys = [
  ...requirementFieldKeys,
  "buildingHeightOrFloorHeight",
] as const;

export const requirementMissingFieldKeySchema = z.enum(
  requirementMissingFieldKeys,
);

export const requirementJsonValueSchema = z.json();
export type RequirementJsonValue = z.infer<
  typeof requirementJsonValueSchema
>;

const requirementFieldSourceRefSchema = z.object({
  pageNumber: z.number().int().positive().nullable().optional(),
  blockIndex: z.number().int().nonnegative().optional(),
  sourceRef: z.string().max(500).nullable().optional(),
  positionData: requirementJsonValueSchema.nullable().optional(),
});

const requirementFieldReviewSnapshotSchema = z
  .object({
    id: z.string().min(1),
    reviewSequence: z.number().int().positive(),
    action: z.enum(["CONFIRM", "CORRECT", "REJECT"]),
    correctedValue: requirementJsonValueSchema.nullable(),
    note: z.string().max(1_000).nullable(),
    actorUserId: z.string().min(1),
    reviewedAt: z.string().datetime({ offset: true }),
  })
  .strict();

export const requirementFieldProvenanceSchema = z.discriminatedUnion(
  "kind",
  [
    z
      .object({
        kind: z.literal("DOCUMENT_CONFIRMED"),
        fileId: z.string().min(1),
        fileVersionId: z.string().min(1),
        extractionId: z.string().min(1),
        extractionFieldId: z.string().min(1),
        pageNumber: z.number().int().positive().nullable(),
        sourceText: z.string().nullable(),
        sourceRef: z.string().max(500).nullable(),
        positionData: requirementJsonValueSchema.nullable(),
        originalValue: requirementJsonValueSchema,
        confirmedValue: requirementJsonValueSchema,
        review: requirementFieldReviewSnapshotSchema,
        sourceRefs: z.array(requirementFieldSourceRefSchema).optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("MANUAL_ENTRY"),
        value: requirementJsonValueSchema,
        requestId: z.string().min(1),
        updatedById: z.string().min(1),
        updatedAt: z.string().datetime({ offset: true }),
      })
      .strict(),
    z
      .object({
        kind: z.literal("ADVISOR_MESSAGE"),
        value: requirementJsonValueSchema,
        messageId: z.string().min(1),
        conversationId: z.string().min(1),
        provider: z.enum(["MOCK", "REAL_PROVIDER"]),
        updatedById: z.string().min(1),
        updatedAt: z.string().datetime({ offset: true }),
      })
      .strict(),
  ],
);

export const requirementDraftSchema = z.object({
  installationScenario: installationScenarioSchema,
  buildingUse: z.string().trim().max(80).optional(),
  buildingType: z.string().trim().max(80).optional(),
  floorCount: z.number().int().min(1).max(200).optional(),
  stopCount: z.number().int().min(1).max(200).optional(),
  floorHeight: z.number().positive().max(20).optional(),
  buildingHeight: z.number().positive().max(1000).optional(),
  shaftWidthMm: z.number().int().positive().max(20_000).optional(),
  shaftDepthMm: z.number().int().positive().max(20_000).optional(),
  pitDepthMm: z.number().int().positive().max(20_000).optional(),
  overheadMm: z.number().int().positive().max(20_000).optional(),
  budgetMin: z.number().int().nonnegative().max(1_000_000_000).optional(),
  budgetMax: z.number().int().nonnegative().max(1_000_000_000).optional(),
  externalInstallationAllowed: z.boolean().optional(),
  wheelchairAccessRequired: z.boolean().optional(),
  buildingDescription: z.string().trim().max(4_000).optional(),
  siteConditions: z.string().trim().max(4_000).optional(),
  drawingStatus: z.enum([
    "NONE",
    "AVAILABLE_NOT_ANALYZED",
    "ANALYSIS_UNAVAILABLE",
  ]).optional(),
  existingElevatorDescription: z.string().trim().max(4_000).optional(),
  renovationGoal: z.string().trim().max(2_000).optional(),
  fieldSources: z.record(z.string(), z.string()).optional(),
  fieldProvenance: z
    .record(z.string(), requirementFieldProvenanceSchema)
    .optional(),
  missingFields: z.array(requirementMissingFieldKeySchema).default([]),
  professionalReviewRequired: z.boolean().default(true),
});

export const advisorCreateSchema = z.object({
  installationScenario: installationScenarioSchema,
});

export const advisorMessageRequestSchema = z.object({
  content: z.string().trim().min(1).max(4_000),
  guidedChoiceId: z.string().min(1).max(80).optional(),
  expectedRequirementVersion: z.number().int().positive().optional(),
});

export const requirementUpdateSchema = requirementDraftSchema
  .omit({
    fieldSources: true,
    fieldProvenance: true,
    missingFields: true,
    professionalReviewRequired: true,
  })
  .partial()
  .extend({
    installationScenario: installationScenarioSchema.optional(),
    clearFields: z
      .array(clearableRequirementFieldKeySchema)
      .max(clearableRequirementFieldKeys.length)
      .optional(),
    expectedVersion: z.number().int().positive().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    for (const field of value.clearFields ?? []) {
      if (value[field] !== undefined) {
        context.addIssue({
          code: "custom",
          path: ["clearFields"],
          message: `字段 ${field} 不能同时更新和清空。`,
        });
      }
    }
  });

export const requirementConfirmSchema = z.object({
  expectedVersion: z.number().int().positive(),
});

export const requirementFromExtractionSchema = z
  .object({
    fileId: z.string().trim().min(1).max(128),
    versionId: z.string().trim().min(1).max(128),
    extractionId: z.string().trim().min(1).max(128),
  })
  .strict();

export const mvpProjectCreateSchema = z.object({
  name: z.string().trim().min(1).max(160),
  address: z.string().trim().min(1).max(300),
  installationScenario: installationScenarioSchema,
}).strict();

export const productSpecSchema = z.object({
  capacityKg: z.number().int().positive().max(100_000).optional(),
  speedMps: z.number().positive().max(20).optional(),
  maxFloors: z.number().int().positive().max(200).optional(),
  maxStops: z.number().int().positive().max(200).optional(),
  maxTravelM: z.number().positive().max(1_000).optional(),
  shaftWidthMm: z.number().int().positive().max(20_000).optional(),
  shaftDepthMm: z.number().int().positive().max(20_000).optional(),
  pitDepthMm: z.number().int().positive().max(20_000).optional(),
  overheadMm: z.number().int().positive().max(20_000).optional(),
  doorConfiguration: z.string().trim().max(100).optional(),
  machineRoomType: z.enum(["MRL", "MR", "UNKNOWN"]).default("UNKNOWN"),
  supportsWheelchairAccess: z.boolean().optional(),
  wheelchairAccessSourceReference: z
    .string()
    .trim()
    .max(500)
    .optional(),
});

export const priceScopeSchema = z.enum([
  "EQUIPMENT_ONLY",
  "INSTALLATION_ONLY",
  "WHOLE_ITEM",
  "UNKNOWN",
  "HISTORICAL_PROJECT_EQUIPMENT_ONLY",
  "HISTORICAL_PROJECT_INSTALLATION_ONLY",
  "HISTORICAL_PROJECT_WHOLE_ITEM",
  "HISTORICAL_PROJECT_UNKNOWN",
]);

export const productPriceSchema = z
  .object({
    minimumAmount: z.number().int().nonnegative().max(1_000_000_000).optional(),
    maximumAmount: z.number().int().nonnegative().max(1_000_000_000).optional(),
    equipmentPriceAmount: z
      .number()
      .int()
      .nonnegative()
      .max(1_000_000_000)
      .optional(),
    installationFeeAmount: z
      .number()
      .int()
      .nonnegative()
      .max(1_000_000_000)
      .optional(),
    wholeItemPriceAmount: z
      .number()
      .int()
      .nonnegative()
      .max(1_000_000_000)
      .optional(),
    conflictingWholeItemPriceAmount: z
      .number()
      .int()
      .nonnegative()
      .max(1_000_000_000)
      .optional(),
    priceScope: priceScopeSchema.optional(),
    priceEvidenceConflict: z.boolean().optional(),
    currency: z.string().trim().min(3).max(8).default("CNY"),
    region: z.string().trim().min(1).max(80).default("DEMO"),
    validityStatus: z.enum(["DEMO_MOCK", "VALID", "EXPIRED"]),
    sourceReference: z.string().trim().max(500).optional(),
  })
  .superRefine((value, context) => {
    if (
      value.minimumAmount !== undefined &&
      value.maximumAmount !== undefined &&
      value.minimumAmount > value.maximumAmount
    ) {
      context.addIssue({
        code: "custom",
        path: ["maximumAmount"],
        message: "最高价格不能低于最低价格。",
      });
    }
  });

function validateCatalogProvenance(
  value: {
    verificationStatus: "DEMO_MOCK" | "UNVERIFIED" | "VERIFIED" | "EXPIRED";
    sourceReference?: string;
    price?: {
      validityStatus: "DEMO_MOCK" | "VALID" | "EXPIRED";
      sourceReference?: string;
    };
  },
  context: z.RefinementCtx,
): void {
  if (value.verificationStatus === "VERIFIED" && !value.sourceReference) {
    context.addIssue({
      code: "custom",
      path: ["sourceReference"],
      message: "已审核产品必须提供来源。",
    });
  }
  if (
    value.price?.validityStatus === "VALID" &&
    !value.price.sourceReference
  ) {
    context.addIssue({
      code: "custom",
      path: ["price", "sourceReference"],
      message: "有效价格必须提供来源。",
    });
  }
}

export const productCreateSchema = z
  .object({
    manufacturerName: z.string().trim().min(1).max(160),
    brandName: z.string().trim().min(1).max(120),
    modelCode: z.string().trim().min(1).max(100),
    configurationCode: z.string().trim().min(1).max(120),
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().max(4_000).optional(),
    applicableScenarios: z
      .array(installationScenarioSchema)
      .min(1)
      .max(3),
    verificationStatus: z.enum([
      "DEMO_MOCK",
      "UNVERIFIED",
      "VERIFIED",
      "EXPIRED",
    ]),
    sourceReference: z.string().trim().max(500).optional(),
    specification: productSpecSchema,
    price: productPriceSchema.optional(),
  })
  .superRefine(validateCatalogProvenance);

export const productUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().max(4_000).optional(),
    applicableScenarios: z.array(installationScenarioSchema).min(1).max(3),
    verificationStatus: z.enum([
      "DEMO_MOCK",
      "UNVERIFIED",
      "VERIFIED",
      "EXPIRED",
    ]),
    sourceReference: z.string().trim().max(500).optional(),
    specification: productSpecSchema,
    price: productPriceSchema.optional(),
  })
  .superRefine(validateCatalogProvenance);

export const productReviewSchema = z
  .object({
    decision: z.enum(["VERIFIED", "UNVERIFIED", "EXPIRED"]),
    note: z.string().trim().min(1).max(1_000),
    // Optional here so a missing version reaches the review transaction and
    // can return a recoverable 409 with refresh guidance.
    candidateVersion: z.string().trim().max(200).optional(),
  })
  .strict();

export const selectionRequestSchema = z.object({
  requirementVersion: z.number().int().positive(),
});

export const salesHandoffReviewShareModeSchema = z.enum([
  "NOT_SHARED",
  "BOUND_PAIR",
]);

export const salesHandoffCreateSchema = z
  .object({
    summary: z.string().trim().min(1).max(4_000),
    budgetConcern: z.string().trim().max(2_000).optional(),
    reviewShareMode: salesHandoffReviewShareModeSchema.default(
      "NOT_SHARED",
    ),
    baselineExtractionId: z.string().trim().min(1).max(128).optional(),
    comparisonExtractionId: z.string().trim().min(1).max(128).optional(),
    reviewSnapshotDigest: z
      .string()
      .trim()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.reviewShareMode === "NOT_SHARED") {
      if (
        value.baselineExtractionId !== undefined ||
        value.comparisonExtractionId !== undefined ||
        value.reviewSnapshotDigest !== undefined
      ) {
        context.addIssue({
          code: "custom",
          path: ["reviewShareMode"],
          message: "不共享核对事项时不能提交版本对或摘要",
        });
      }
      return;
    }

    if (
      !value.baselineExtractionId ||
      !value.comparisonExtractionId ||
      value.baselineExtractionId === value.comparisonExtractionId
    ) {
      context.addIssue({
        code: "custom",
        path: ["comparisonExtractionId"],
        message: "共享核对事项时必须提供不同的有序版本对",
      });
    }
    if (!value.reviewSnapshotDigest) {
      context.addIssue({
        code: "custom",
        path: ["reviewSnapshotDigest"],
        message: "共享核对事项时必须提供预览摘要",
      });
    }
  });

export const salesFollowUpSchema = z.object({
  projectId: z.string().trim().min(1).max(128),
  status: z.enum([
    "PENDING_FOLLOW_UP",
    "IN_FOLLOW_UP",
    "CUSTOMER_RESPONDED",
    "CLOSED",
  ]),
  contactStatus: z.string().trim().min(1).max(80),
  note: z.string().trim().min(1).max(4_000),
  quoteResponseId: z.string().trim().min(1).max(128).optional(),
  quotePublicationId: z.string().trim().min(1).max(128).optional(),
}).superRefine((value, context) => {
  if (
    (value.quoteResponseId === undefined) !==
    (value.quotePublicationId === undefined)
  ) {
    context.addIssue({
      code: "custom",
      path: ["quoteResponseId"],
      message: "客户回应与报价发布记录必须同时提供",
    });
  }
});

export const salesAssignmentSchema = z.object({
  projectId: z.string().trim().min(1).max(128),
  handoffId: z.string().trim().min(1).max(128),
  salesUserId: z.string().trim().min(1).max(128),
});

export const SALES_HANDOFF_REASSIGN_REASON_MAX_LENGTH = 500;

export const salesHandoffReassignSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    expectedAssigneeId: z.string().trim().min(1).max(128),
    expectedAssignmentVersion: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/)
      .nullable(),
    salesUserId: z.string().trim().min(1).max(128),
    reason: z
      .string()
      .trim()
      .min(1, "请填写改派原因")
      .max(
        SALES_HANDOFF_REASSIGN_REASON_MAX_LENGTH,
        "改派原因不能超过 500 个字符",
      ),
  })
  .strict();

export const salesQualificationSchema = z.object({
  salesUserId: z.string().trim().min(1).max(128),
});

export const surveyorQualificationSchema = z.object({
  surveyorUserId: z.string().trim().min(1).max(128),
});

export const projectReviewerRoleSchema = z.enum([
  "QUOTE_REVIEWER",
  "SURVEY_REVIEWER",
]);

export const projectReviewerAssignmentSchema = z.object({
  reviewerRole: projectReviewerRoleSchema,
  userId: z.string().trim().min(1).max(128),
});

export const quoteDraftLineCategorySchema = z.enum([
  "EQUIPMENT",
  "INSTALLATION",
  "CIVIL_SHAFT",
  "TAX",
]);

export const quoteDraftLineInputSchema = z.object({
  category: quoteDraftLineCategorySchema,
  description: z.string().trim().min(1).max(500),
  amountYuan: z
    .string()
    .trim()
    .regex(
      /^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/,
      "金额必须是最多两位小数的非负人民币金额",
    ),
});

export const QUOTE_CUSTOMER_FACING_NOTE_MAX_LENGTH = 300;

export const quoteDraftSaveSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    scope: z.string().trim().min(1).max(4_000),
    lines: z.array(quoteDraftLineInputSchema).length(4),
    customerFacingNote: z.preprocess(
      (value) => {
        if (value === null || value === undefined) {
          return undefined;
        }
        if (typeof value !== "string") {
          return value;
        }
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : undefined;
      },
      z
        .string()
        .refine(
          (value) =>
            Array.from(value).length <=
            QUOTE_CUSTOMER_FACING_NOTE_MAX_LENGTH,
          "随报价发布给客户的说明不能超过 300 个字符",
        )
        .optional(),
    ),
    selectedProductId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .nullable()
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const categories = new Set(value.lines.map((line) => line.category));
    if (categories.size !== 4) {
      context.addIssue({
        code: "custom",
        path: ["lines"],
        message: "设备、安装、土建或井道、税费必须各提供一项",
      });
    }
  });

export const quoteDraftSubmitSchema = z.object({
  projectId: z.string().trim().min(1).max(128),
  handoffId: z.string().trim().min(1).max(128),
  draftVersionId: z.string().trim().min(1).max(128),
}).strict();

export const quoteReviewDecisionSchema = z.enum([
  "APPROVED",
  "REJECTED",
]);

export const quoteReviewInputSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    versionId: z.string().trim().min(1).max(128),
    decision: quoteReviewDecisionSchema,
    reason: z
      .string()
      .trim()
      .max(4_000, "审核原因不能超过 4000 个字符")
      .optional()
      .transform((value) => value || undefined),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.decision === "REJECTED" && !value.reason) {
      context.addIssue({
        code: "custom",
        path: ["reason"],
        message: "退回报价草稿时必须填写原因",
      });
    }
  });

export const quotePublishSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    versionId: z.string().trim().min(1).max(128),
    validUntil: z
      .string()
      .datetime({ offset: true, message: "报价有效期必须包含时区" })
      .transform((value) => new Date(value).toISOString()),
  })
  .strict();

export const quoteResponseTypeSchema = z.enum([
  "INTERESTED",
  "CONTACT_REQUESTED",
  "ADJUSTMENT_REQUESTED",
]);

export const QUOTE_RESPONSE_ADJUSTMENT_NOTE_MAX_LENGTH = 300;

export const quoteResponseSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    publicationId: z.string().trim().min(1).max(128),
    responseType: quoteResponseTypeSchema,
    adjustmentNote: z.preprocess(
      (value) => {
        if (value === null || value === undefined) {
          return undefined;
        }
        if (typeof value !== "string") {
          return value;
        }
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : undefined;
      },
      z
        .string()
        .refine(
          (value) =>
            Array.from(value).length <=
            QUOTE_RESPONSE_ADJUSTMENT_NOTE_MAX_LENGTH,
          "调整说明不能超过 300 个字符",
        )
        .optional(),
    ),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.responseType !== "ADJUSTMENT_REQUESTED" &&
      value.adjustmentNote !== undefined
    ) {
      context.addIssue({
        code: "custom",
        path: ["adjustmentNote"],
        message: "只有选择“需要调整”时可以提供调整说明。",
      });
    }
  });

export const quoteConfirmationCreateSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    publicationId: z.string().trim().min(1).max(128),
  })
  .strict();

export const contractPreparationDraftCreateSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    quoteConfirmationId: z.string().trim().min(1).max(128),
    quotePublicationId: z.string().trim().min(1).max(128),
  })
  .strict();

export const QUOTE_CONTRACT_PREPARATION_ITEM_NOTE_MAX_LENGTH = 4_000;

export const quoteContractPreparationItemStatusSchema = z.enum([
  "PENDING",
  "VERIFIED",
]);

export const quoteContractPreparationItemUpdateSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    preparationId: z.string().trim().min(1).max(128),
    itemId: z.string().trim().min(1).max(128),
    status: quoteContractPreparationItemStatusSchema,
    expectedLatestFollowupId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .nullable(),
    internalNote: z.preprocess(
      (value) => {
        if (value === null || value === undefined) {
          return undefined;
        }
        if (typeof value !== "string") {
          return value;
        }
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : undefined;
      },
      z
        .string()
        .refine(
          (value) =>
            Array.from(value).length <=
            QUOTE_CONTRACT_PREPARATION_ITEM_NOTE_MAX_LENGTH,
          "内部说明不能超过 4000 个字符",
        )
        .optional(),
    ),
  })
  .strict();

export const contractPreparationReviewSubmitSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    preparationId: z.string().trim().min(1).max(128),
  })
  .strict();

export const contractPreparationReviewDecisionSchema = z.enum([
  "APPROVED",
  "RETURNED",
]);

export const contractPreparationReviewDecisionInputSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    submissionId: z.string().trim().min(1).max(128),
    decision: contractPreparationReviewDecisionSchema,
    reason: z
      .string()
      .trim()
      .max(4_000, "复核原因不能超过 4000 个字符")
      .optional()
      .transform((value) => value || undefined),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.decision === "RETURNED" && !value.reason) {
      context.addIssue({
        code: "custom",
        path: ["reason"],
        message: "退回合同准备复核时必须填写原因",
      });
    }
  });

export const quoteRevisionCreateSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    quoteResponseId: z.string().trim().min(1).max(128),
    quotePublicationId: z.string().trim().min(1).max(128),
  })
  .strict();

export const surveyAppointmentProposalSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    proposedAt: z
      .string()
      .datetime({ offset: true, message: "预约时间必须包含时区" })
      .transform((value) => new Date(value).toISOString()),
  })
  .strict();

export const surveyAppointmentActionSchema = z.enum([
  "CONFIRM",
  "RESCHEDULE_REQUEST",
]);

export const surveyAppointmentResponseSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    appointmentId: z.string().trim().min(1).max(128),
    action: surveyAppointmentActionSchema,
    note: z
      .string()
      .trim()
      .max(1_000)
      .optional()
      .transform((value) => value || undefined),
  })
  .strict();

export const surveyAttendanceRecordSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    appointmentId: z.string().trim().min(1).max(128),
    arrivedAt: z
      .string()
      .datetime({ offset: true, message: "到场时间必须包含时区" })
      .transform((value) => new Date(value).toISOString()),
    pendingMaterials: z.string().trim().max(2_000).default(""),
    nextStep: z
      .string()
      .trim()
      .min(1, "请填写下一步安排")
      .max(2_000),
  })
  .strict();

export const surveyChecklistAddSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    attendanceId: z.string().trim().min(1).max(128),
    label: z
      .string()
      .trim()
      .min(1, "请填写待补资料")
      .max(500),
  })
  .strict();

export const surveyChecklistReceiveSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    attendanceId: z.string().trim().min(1).max(128),
    itemId: z.string().trim().min(1).max(128),
  })
  .strict();

export const surveyDocumentReviewSubmitSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    attendanceId: z.string().trim().min(1).max(128),
  })
  .strict();

export const surveyDocumentReviewDecisionSchema = z.enum([
  "CONFIRMED",
  "RETURNED",
]);

export const surveyDocumentReviewInputSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    submissionId: z.string().trim().min(1).max(128),
    decision: surveyDocumentReviewDecisionSchema,
    publicRequirement: z
      .string()
      .trim()
      .max(4_000, "补充要求不能超过 4000 个字符")
      .optional()
      .transform((value) => value || undefined),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.decision === "RETURNED" && !value.publicRequirement) {
      context.addIssue({
        code: "custom",
        path: ["publicRequirement"],
        message: "退回时必须填写客户可见的补充要求",
      });
    }
  });

export const surveyDispatchAssignSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    appointmentId: z.string().trim().min(1).max(128),
    surveyorUserId: z.string().trim().min(1).max(128),
    note: z
      .string()
      .trim()
      .max(1_000)
      .optional()
      .transform((value) => value || undefined),
  })
  .strict();

export const surveyFieldMeasurementsSchema = z
  .object({
    floorCount: z.number().int().min(1).max(200).nullable().optional(),
    stopCount: z.number().int().min(1).max(200).nullable().optional(),
    floorHeightM: z.number().min(1).max(20).nullable().optional(),
    shaftWidthMm: z.number().int().min(500).max(10_000).nullable().optional(),
    shaftDepthMm: z.number().int().min(500).max(10_000).nullable().optional(),
    pitDepthMm: z.number().int().min(0).max(5_000).nullable().optional(),
    overheadMm: z.number().int().min(0).max(20_000).nullable().optional(),
    note: z
      .string()
      .trim()
      .max(1_000)
      .optional()
      .transform((value) => value || undefined),
  })
  .strict();

export const surveyFieldAttachmentSchema = z
  .object({
    fileId: z.string().trim().min(1).max(128),
    fileVersionId: z.string().trim().min(1).max(128),
    displayName: z.string().trim().min(1).max(255),
  })
  .strict();

export const surveyFieldReportSubmitSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    dispatchId: z.string().trim().min(1).max(128),
    arrivedAt: z
      .string()
      .datetime({ offset: true, message: "到场时间必须包含时区" })
      .transform((value) => new Date(value).toISOString()),
    surveyUnit: z
      .string()
      .trim()
      .min(1, "请填写勘察单位")
      .max(120, "勘察单位不能超过 120 个字符"),
    measurements: surveyFieldMeasurementsSchema,
    pendingMaterials: z.string().trim().max(2_000).default(""),
    nextStep: z
      .string()
      .trim()
      .min(1, "请填写下一步安排")
      .max(500, "下一步安排不能超过 500 个字符"),
    note: z
      .string()
      .trim()
      .max(2_000)
      .optional()
      .transform((value) => value || undefined),
    attachments: z.array(surveyFieldAttachmentSchema).max(20).default([]),
  })
  .strict();

export const surveyFieldReportDecisionSchema = z.enum([
  "CONFIRMED",
  "RETURNED",
]);

export const surveyFieldReportReviewSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    reportId: z.string().trim().min(1).max(128),
    expectedReportVersion: z.number().int().min(1).max(2_147_483_647),
    decision: surveyFieldReportDecisionSchema,
    comment: z
      .string()
      .trim()
      .max(2_000, "审核意见不能超过 2000 个字符")
      .optional()
      .transform((value) => value || undefined),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.decision === "RETURNED" && !value.comment) {
      context.addIssue({
        code: "custom",
        path: ["comment"],
        message: "退回时请填写审核意见",
      });
    }
  });
export const surveyVerificationFieldKeySchema = z.enum([
  "floorCount",
  "stopCount",
  "floorHeightM",
  "shaftWidthMm",
  "shaftDepthMm",
  "pitDepthMm",
  "overheadMm",
]);

export const surveyFieldVerificationEntrySchema = z
  .object({
    fieldKey: surveyVerificationFieldKeySchema,
    valueNumber: z.number().positive().max(100_000),
    note: z
      .string()
      .trim()
      .max(1_000)
      .optional()
      .transform((value) => value || undefined),
  })
  .strict();

export const surveyFieldVerificationSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    reportId: z.string().trim().min(1).max(128),
    expectedReportVersion: z.number().int().min(1).max(2_147_483_647),
    fields: z
      .array(surveyFieldVerificationEntrySchema)
      .min(1, "至少核实一项实测字段")
      .max(7),
  })
  .strict();

export const surveyRecheckRequestSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    reportId: z.string().trim().min(1).max(128),
    reason: z
      .string()
      .trim()
      .min(1, "请填写需要补测的原因")
      .max(500),
  })
  .strict();

export const postSurveySelectionSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    reportId: z.string().trim().min(1).max(128),
  })
  .strict();

export const signedContractArchiveCreateSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    quoteConfirmationId: z.string().trim().min(1).max(128),
    fileId: z.string().trim().min(1).max(128),
    fileVersionId: z.string().trim().min(1).max(128),
    displayName: z.string().trim().min(1).max(255),
    note: z
      .string()
      .trim()
      .max(2_000)
      .optional()
      .transform((value) => value || undefined),
  })
  .strict();

export const signedContractArchivePublishSchema = z
  .object({
    projectId: z.string().trim().min(1).max(128),
    handoffId: z.string().trim().min(1).max(128),
    archiveId: z.string().trim().min(1).max(128),
  })
  .strict();
export type InstallationScenario = z.infer<
  typeof installationScenarioSchema
>;
export type RequirementDraft = z.infer<typeof requirementDraftSchema>;
export type RequirementFieldProvenance = z.infer<
  typeof requirementFieldProvenanceSchema
>;
export type RequirementMissingFieldKey = z.infer<
  typeof requirementMissingFieldKeySchema
>;
export type AdvisorMessageRequest = z.infer<
  typeof advisorMessageRequestSchema
>;
export type RequirementUpdate = z.infer<typeof requirementUpdateSchema>;
export type RequirementFromExtractionInput = z.infer<
  typeof requirementFromExtractionSchema
>;
export type MvpProjectCreateInput = z.infer<
  typeof mvpProjectCreateSchema
>;
export type ProductCreateInput = z.infer<typeof productCreateSchema>;
export type ProductUpdateInput = z.infer<typeof productUpdateSchema>;
export type ProductReviewInput = z.infer<typeof productReviewSchema>;
export type ProductSpecInput = z.infer<typeof productSpecSchema>;
export type ProductPriceInput = z.infer<typeof productPriceSchema>;
export type PriceScope = z.infer<typeof priceScopeSchema>;
export type SalesHandoffCreateInput = z.infer<
  typeof salesHandoffCreateSchema
>;
export type SalesHandoffReviewShareMode = z.infer<
  typeof salesHandoffReviewShareModeSchema
>;
export type SalesFollowUpInput = z.infer<typeof salesFollowUpSchema>;
export type SalesAssignmentInput = z.infer<
  typeof salesAssignmentSchema
>;
export type SalesHandoffReassignInput = z.infer<
  typeof salesHandoffReassignSchema
>;
export type SalesQualificationInput = z.infer<
  typeof salesQualificationSchema
>;
export type SurveyorQualificationInput = z.infer<
  typeof surveyorQualificationSchema
>;
export type ProjectReviewerRole = z.infer<
  typeof projectReviewerRoleSchema
>;
export type ProjectReviewerAssignmentInput = z.infer<
  typeof projectReviewerAssignmentSchema
>;
export type QuoteDraftLineCategory = z.infer<
  typeof quoteDraftLineCategorySchema
>;
export type QuoteDraftLineInput = z.infer<typeof quoteDraftLineInputSchema>;
export type QuoteDraftSaveInput = z.infer<typeof quoteDraftSaveSchema>;
export type QuoteDraftSubmitInput = z.infer<typeof quoteDraftSubmitSchema>;
export type QuoteReviewDecision = z.infer<
  typeof quoteReviewDecisionSchema
>;
export type QuoteReviewInput = z.infer<typeof quoteReviewInputSchema>;
export type QuotePublishInput = z.infer<typeof quotePublishSchema>;
export type QuoteResponseType = z.infer<typeof quoteResponseTypeSchema>;
export type QuoteResponseInput = z.infer<typeof quoteResponseSchema>;
export type QuoteConfirmationCreateInput = z.infer<
  typeof quoteConfirmationCreateSchema
>;
export type ContractPreparationDraftCreateInput = z.infer<
  typeof contractPreparationDraftCreateSchema
>;
export type QuoteContractPreparationItemStatus = z.infer<
  typeof quoteContractPreparationItemStatusSchema
>;
export type QuoteContractPreparationItemUpdateInput = z.infer<
  typeof quoteContractPreparationItemUpdateSchema
>;
export type ContractPreparationReviewSubmitInput = z.infer<
  typeof contractPreparationReviewSubmitSchema
>;
export type ContractPreparationReviewDecision = z.infer<
  typeof contractPreparationReviewDecisionSchema
>;
export type ContractPreparationReviewDecisionInput = z.infer<
  typeof contractPreparationReviewDecisionInputSchema
>;
export type QuoteRevisionCreateInput = z.infer<
  typeof quoteRevisionCreateSchema
>;
export type SurveyAppointmentProposalInput = z.infer<
  typeof surveyAppointmentProposalSchema
>;
export type SurveyAppointmentAction = z.infer<
  typeof surveyAppointmentActionSchema
>;
export type SurveyAppointmentResponseInput = z.infer<
  typeof surveyAppointmentResponseSchema
>;
export type SurveyAttendanceRecordInput = z.infer<
  typeof surveyAttendanceRecordSchema
>;
export type SurveyChecklistAddInput = z.infer<
  typeof surveyChecklistAddSchema
>;
export type SurveyChecklistReceiveInput = z.infer<
  typeof surveyChecklistReceiveSchema
>;
export type SurveyDocumentReviewSubmitInput = z.infer<
  typeof surveyDocumentReviewSubmitSchema
>;
export type SurveyDocumentReviewDecision = z.infer<
  typeof surveyDocumentReviewDecisionSchema
>;
export type SurveyDocumentReviewInput = z.infer<
  typeof surveyDocumentReviewInputSchema
>;

export type SurveyDispatchAssignInput = z.infer<
  typeof surveyDispatchAssignSchema
>;
export type SurveyFieldMeasurements = z.infer<
  typeof surveyFieldMeasurementsSchema
>;
export type SurveyFieldAttachment = z.infer<
  typeof surveyFieldAttachmentSchema
>;
export type SurveyFieldReportSubmitInput = z.infer<
  typeof surveyFieldReportSubmitSchema
>;
export type SurveyFieldReportDecision = z.infer<
  typeof surveyFieldReportDecisionSchema
>;
export type SurveyFieldReportReviewInput = z.infer<
  typeof surveyFieldReportReviewSchema
>;
export type SurveyVerificationFieldKey = z.infer<
  typeof surveyVerificationFieldKeySchema
>;
export type SurveyFieldVerificationEntry = z.infer<
  typeof surveyFieldVerificationEntrySchema
>;
export type SurveyFieldVerificationInput = z.infer<
  typeof surveyFieldVerificationSchema
>;
export type SurveyRecheckRequestInput = z.infer<
  typeof surveyRecheckRequestSchema
>;
export type PostSurveySelectionInput = z.infer<
  typeof postSurveySelectionSchema
>;
export type SignedContractArchiveCreateInput = z.infer<
  typeof signedContractArchiveCreateSchema
>;
export type SignedContractArchivePublishInput = z.infer<
  typeof signedContractArchivePublishSchema
>;
