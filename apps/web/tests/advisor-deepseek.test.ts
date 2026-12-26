import { describe, expect, it, vi } from "vitest";

import type { RequirementDraft } from "@elevator/contracts";

import {
  isDeepSeekAdvisorEnabled,
  requestDeepSeekAdvisorTurn,
  resolveDeepSeekAdvisorTarget,
} from "@/modules/advisor/deepseek-advisor";

function completion(content: unknown): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: JSON.stringify(content) } }],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function requirement(
  fields: Partial<RequirementDraft> = {},
): RequirementDraft {
  return {
    installationScenario: "OLD_BUILDING_ADDITION",
    missingFields: [],
    professionalReviewRequired: true,
    ...fields,
  };
}

function deepSeekRequest(payload: Response | Error): typeof fetch {
  return vi.fn(async () => {
    if (payload instanceof Error) {
      throw payload;
    }
    return payload;
  }) as unknown as typeof fetch;
}

describe("isDeepSeekAdvisorEnabled", () => {
  const baseEnv = {
    NODE_ENV: "development",
    DEEPSEEK_PREVIEW_API_KEY: "test-key",
  } as NodeJS.ProcessEnv;

  it("requires development mode, an api key and an allowlisted old-building project", () => {
    expect(
      isDeepSeekAdvisorEnabled({
        projectId: "project-a",
        scenario: "OLD_BUILDING_ADDITION",
        env: { ...baseEnv, DEEPSEEK_ADVISOR_DEMO_PROJECT_ID: "project-a" },
      }),
    ).toBe(true);
    expect(
      isDeepSeekAdvisorEnabled({
        projectId: "project-a",
        scenario: "OLD_BUILDING_ADDITION",
        env: { ...baseEnv, DEEPSEEK_ADVISOR_DEMO_PROJECT_ID: "project-b" },
      }),
    ).toBe(false);
    expect(
      isDeepSeekAdvisorEnabled({
        projectId: "any-project",
        scenario: "OLD_BUILDING_ADDITION",
        env: { ...baseEnv, DEEPSEEK_ADVISOR_DEMO_ALLOW_OLD_BUILDING: "true" },
      }),
    ).toBe(true);
    expect(
      isDeepSeekAdvisorEnabled({
        projectId: "any-project",
        scenario: "OLD_BUILDING_ADDITION",
        env: {
          ...baseEnv,
          NODE_ENV: "test",
          DEEPSEEK_ADVISOR_DEMO_ALLOW_OLD_BUILDING: "true",
        },
      }),
    ).toBe(true);
    expect(
      isDeepSeekAdvisorEnabled({
        projectId: "any-project",
        scenario: "NEW_BUILDING_INSTALLATION",
        env: { ...baseEnv, DEEPSEEK_ADVISOR_DEMO_ALLOW_OLD_BUILDING: "true" },
      }),
    ).toBe(false);
    expect(
      isDeepSeekAdvisorEnabled({
        projectId: "any-project",
        scenario: "OLD_BUILDING_ADDITION",
        env: {
          ...baseEnv,
          NODE_ENV: "production",
          DEEPSEEK_ADVISOR_DEMO_ALLOW_OLD_BUILDING: "true",
        },
      }),
    ).toBe(false);
    expect(
      isDeepSeekAdvisorEnabled({
        projectId: "any-project",
        scenario: "OLD_BUILDING_ADDITION",
        env: {
          ...baseEnv,
          DEEPSEEK_PREVIEW_API_KEY: "   ",
          DEEPSEEK_ADVISOR_DEMO_ALLOW_OLD_BUILDING: "true",
        },
      }),
    ).toBe(false);
  });

  it("allows an enabled loopback target with its own placeholder credential only", () => {
    const loopbackBase = {
      NODE_ENV: "test",
      DEEPSEEK_ADVISOR_ENDPOINT: "http://127.0.0.1:3641/chat/completions",
      DEEPSEEK_ADVISOR_DEMO_ALLOW_OLD_BUILDING: "true",
    } as NodeJS.ProcessEnv;
    expect(
      isDeepSeekAdvisorEnabled({
        projectId: "any-project",
        scenario: "OLD_BUILDING_ADDITION",
        env: {
          ...loopbackBase,
          DEEPSEEK_ADVISOR_ALLOW_LOOPBACK: "true",
          DEEPSEEK_ADVISOR_LOOPBACK_API_KEY: "loopback-key",
        },
      }),
    ).toBe(true);
    expect(
      isDeepSeekAdvisorEnabled({
        projectId: "any-project",
        scenario: "OLD_BUILDING_ADDITION",
        env: {
          ...loopbackBase,
          DEEPSEEK_ADVISOR_LOOPBACK_API_KEY: "loopback-key",
        },
      }),
    ).toBe(false);
    expect(
      isDeepSeekAdvisorEnabled({
        projectId: "any-project",
        scenario: "OLD_BUILDING_ADDITION",
        env: {
          ...baseEnv,
          DEEPSEEK_ADVISOR_ENDPOINT: "https://example.com/chat/completions",
          DEEPSEEK_ADVISOR_DEMO_ALLOW_OLD_BUILDING: "true",
        },
      }),
    ).toBe(false);
  });
});

describe("requestDeepSeekAdvisorTurn", () => {
  it("records a budget range, then floors and stops separately, and only asks for missing fields", async () => {
    const first = await requestDeepSeekAdvisorTurn({
      apiKey: "test-key",
      scenario: "OLD_BUILDING_ADDITION",
      currentRequirement: requirement(),
      userMessage: "住宅旧楼加装，预算 35–36 万。",
      request: deepSeekRequest(
        completion({
          patch: {
            buildingUse: "住宅",
            budgetMin: 350_000,
            budgetMax: 360_000,
          },
          clears: [],
          clarifications: [],
          assistantMessage: "已记录建筑用途与预算范围。",
        }),
      ),
    });
    expect(first.diagnostic.failureStage).toBe("PASSED");
    expect(first.reply?.provider).toBe("REAL_PROVIDER");
    expect(first.reply?.providerSource).toBe("DEEPSEEK_OFFICIAL");
    expect(first.diagnostic.endpointKind).toBe("OFFICIAL");
    expect(first.reply?.requirementPatch).toMatchObject({
      buildingUse: "住宅",
      budgetMin: 350_000,
      budgetMax: 360_000,
    });
    expect(first.reply?.missingFields).toEqual([
      "floorCount",
      "buildingHeightOrFloorHeight",
      "externalInstallationAllowed",
    ]);
    expect(first.reply?.answerText).toContain("建筑大约有多少层");
    expect(first.reply?.answerText).not.toContain(
      "客户期望的设备与安装总预算范围",
    );

    const second = await requestDeepSeekAdvisorTurn({
      apiKey: "test-key",
      scenario: "OLD_BUILDING_ADDITION",
      currentRequirement: requirement({
        buildingUse: "住宅",
        budgetMin: 350_000,
        budgetMax: 360_000,
        floorCount: 8,
        stopCount: 7,
      }),
      userMessage: "建筑 8 层，实际停 7 站。",
      request: deepSeekRequest(
        completion({
          patch: { floorCount: 8, stopCount: 7 },
          clears: [],
          clarifications: [],
          assistantMessage: "已记录楼层数量与实际停靠站数。",
        }),
      ),
    });
    expect(second.diagnostic.failureStage).toBe("PASSED");
    expect(second.reply?.requirementPatch).toMatchObject({
      floorCount: 8,
      stopCount: 7,
    });
    expect(second.reply?.missingFields).toEqual([
      "buildingHeightOrFloorHeight",
      "externalInstallationAllowed",
    ]);
    expect(second.reply?.answerText).toContain("每层层高或建筑总高度");
    expect(second.reply?.answerText).not.toContain("建筑大约有多少层");
    expect(second.reply?.answerText).not.toContain("总预算范围");

    const third = await requestDeepSeekAdvisorTurn({
      apiKey: "test-key",
      scenario: "OLD_BUILDING_ADDITION",
      currentRequirement: requirement({
        buildingUse: "住宅",
        budgetMin: 350_000,
        budgetMax: 360_000,
        floorCount: 8,
        stopCount: 7,
        floorHeight: 3,
        externalInstallationAllowed: false,
      }),
      userMessage: "层高 3 米，外装不允许。",
      request: deepSeekRequest(
        completion({
          patch: { floorHeight: 3, externalInstallationAllowed: false },
          clears: [],
          clarifications: [],
          assistantMessage: "已记录层高与外装条件。",
        }),
      ),
    });
    expect(third.reply?.missingFields).toEqual([]);
    expect(third.reply?.answerText).toContain("需求信息已基本齐全");
  });

  it("drops a contradicted field and asks the customer to clarify instead of guessing", async () => {
    const result = await requestDeepSeekAdvisorTurn({
      apiKey: "test-key",
      scenario: "OLD_BUILDING_ADDITION",
      currentRequirement: requirement({
        buildingUse: "住宅",
        budgetMin: 350_000,
        budgetMax: 360_000,
      }),
      userMessage: "8 层或者 12 层，记不清了。",
      request: deepSeekRequest(
        completion({
          patch: { floorCount: 12 },
          clears: [],
          clarifications: ["floorCount"],
          assistantMessage: "楼层数量需要先确认。",
        }),
      ),
    });
    expect(result.diagnostic.failureStage).toBe("PASSED");
    expect(result.reply?.requirementPatch.floorCount).toBeUndefined();
    expect(result.reply?.clarificationFields).toEqual(["floorCount"]);
    expect(result.reply?.missingFields).toContain("floorCount");
    expect(result.reply?.answerText).toContain("以下字段需要你核对：楼层数量");
  });

  it("treats an inverted budget range as a clarification", async () => {
    const result = await requestDeepSeekAdvisorTurn({
      apiKey: "test-key",
      scenario: "OLD_BUILDING_ADDITION",
      currentRequirement: requirement({ buildingUse: "住宅" }),
      userMessage: "预算 36–35 万。",
      request: deepSeekRequest(
        completion({
          patch: { budgetMin: 360_000, budgetMax: 350_000 },
          clears: [],
          clarifications: [],
          assistantMessage: "预算区间需要注意。",
        }),
      ),
    });
    expect(result.diagnostic.failureStage).toBe("PASSED");
    expect(result.reply?.requirementPatch.budgetMin).toBeUndefined();
    expect(result.reply?.requirementPatch.budgetMax).toBeUndefined();
    expect(result.reply?.clarificationFields).toEqual(
      expect.arrayContaining(["budgetMin", "budgetMax"]),
    );
    expect(result.reply?.missingFields).toContain("budgetMax");
  });

  it("rejects engineering parameters, question text and malformed completions with a fallback signal", async () => {
    const engineering = await requestDeepSeekAdvisorTurn({
      apiKey: "test-key",
      scenario: "OLD_BUILDING_ADDITION",
      currentRequirement: requirement(),
      userMessage: "井道宽 2200mm。",
      request: deepSeekRequest(
        completion({
          patch: { shaftWidthMm: 2200 },
          clears: [],
          clarifications: [],
          assistantMessage: "已记录井道宽度。",
        }),
      ),
    });
    expect(engineering.reply).toBeNull();
    expect(engineering.diagnostic.failureStage).toBe("PAYLOAD_SCHEMA_REJECTED");

    const question = await requestDeepSeekAdvisorTurn({
      apiKey: "test-key",
      scenario: "OLD_BUILDING_ADDITION",
      currentRequirement: requirement(),
      userMessage: "住宅。",
      request: deepSeekRequest(
        completion({
          patch: { buildingUse: "住宅" },
          clears: [],
          clarifications: [],
          assistantMessage: "请问建筑多少层？",
        }),
      ),
    });
    expect(question.reply).toBeNull();
    expect(question.diagnostic.failureStage).toBe(
      "SEMANTIC_VALIDATION_REJECTED",
    );

    const badJson = await requestDeepSeekAdvisorTurn({
      apiKey: "test-key",
      scenario: "OLD_BUILDING_ADDITION",
      currentRequirement: requirement(),
      userMessage: "住宅。",
      request: deepSeekRequest(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "not-json" } }],
          }),
          { status: 200 },
        ),
      ),
    });
    expect(badJson.reply).toBeNull();
    expect(badJson.diagnostic.failureStage).toBe("PAYLOAD_PARSE_ERROR");
  });

  it("reports upstream failures and missing keys without throwing", async () => {
    const missingKey = await requestDeepSeekAdvisorTurn({
      apiKey: undefined,
      scenario: "OLD_BUILDING_ADDITION",
      currentRequirement: requirement(),
      userMessage: "住宅。",
    });
    expect(missingKey.reply).toBeNull();
    expect(missingKey.diagnostic.failureStage).toBe("SKIPPED_MISSING_KEY");

    const upstream = await requestDeepSeekAdvisorTurn({
      apiKey: "test-key",
      scenario: "OLD_BUILDING_ADDITION",
      currentRequirement: requirement(),
      userMessage: "住宅。",
      request: deepSeekRequest(new Response("busy", { status: 429 })),
    });
    expect(upstream.reply).toBeNull();
    expect(upstream.diagnostic.failureStage).toBe("UPSTREAM_HTTP_ERROR");
    expect(upstream.diagnostic.httpStatus).toBe(429);

    const network = await requestDeepSeekAdvisorTurn({
      apiKey: "test-key",
      scenario: "OLD_BUILDING_ADDITION",
      currentRequirement: requirement(),
      userMessage: "住宅。",
      request: deepSeekRequest(new TypeError("fetch failed")),
    });
    expect(network.reply).toBeNull();
    expect(network.diagnostic.failureStage).toBe("NETWORK_ERROR");
  });

  it("uses only the loopback placeholder credential for a loopback endpoint", async () => {
    const calls: Array<{
      url: string;
      authorization: string | undefined;
    }> = [];
    const request = vi.fn(async (url: unknown, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url: String(url),
        authorization: headers.Authorization,
      });
      return completion({
        patch: {
          buildingUse: "住宅",
          budgetMin: 350_000,
          budgetMax: 360_000,
        },
        clears: [],
        clarifications: [],
        assistantMessage: "已记录建筑用途与预算范围。",
      });
    }) as unknown as typeof fetch;

    const result = await requestDeepSeekAdvisorTurn({
      apiKey: "official-key-must-not-be-sent",
      loopbackApiKey: "loopback-placeholder-key",
      allowLoopback: true,
      scenario: "OLD_BUILDING_ADDITION",
      currentRequirement: requirement(),
      userMessage: "住宅旧楼加装，预算 35–36 万。",
      endpoint: "http://127.0.0.1:3641/chat/completions",
      request,
    });
    expect(result.diagnostic.failureStage).toBe("PASSED");
    expect(result.diagnostic.endpointKind).toBe("LOOPBACK");
    expect(result.reply?.provider).toBe("REAL_PROVIDER");
    expect(result.reply?.providerSource).toBe("DEEPSEEK_LOOPBACK");
    expect(calls[0]?.url).toBe("http://127.0.0.1:3641/chat/completions");
    expect(calls[0]?.authorization).toBe(
      "Bearer loopback-placeholder-key",
    );
    expect(calls[0]?.authorization ?? "").not.toContain(
      "official-key-must-not-be-sent",
    );
  });
});

describe("DeepSeek endpoint restrictions", () => {
  const baseInput = {
    scenario: "OLD_BUILDING_ADDITION" as const,
    currentRequirement: requirement(),
    userMessage: "住宅旧楼加装，预算 35–36 万。",
  };

  it("rejects non-official remote endpoints before any request is made", async () => {
    for (const endpoint of [
      "https://example.com/chat/completions",
      "http://api.deepseek.com/chat/completions",
      "https://api.deepseek.com.evil.example/chat/completions",
      "http://10.0.0.5/chat/completions",
    ]) {
      const request = vi.fn(async () => completion({}));
      const result = await requestDeepSeekAdvisorTurn({
        ...baseInput,
        apiKey: "official-key",
        endpoint,
        request: request as unknown as typeof fetch,
      });
      expect(result.reply).toBeNull();
      expect(result.diagnostic.failureStage).toBe("ENDPOINT_REJECTED");
      expect(result.diagnostic.endpointKind).toBe("REJECTED");
      expect(request).not.toHaveBeenCalled();
    }
  });

  it("requires explicit loopback enablement and a separate placeholder credential", async () => {
    const loopbackEndpoint = "http://127.0.0.1:3641/chat/completions";
    const cases: Array<{
      allowLoopback: boolean;
      loopbackApiKey?: string;
      apiKey?: string;
    }> = [
      { allowLoopback: false, loopbackApiKey: "loopback-key" },
      { allowLoopback: true },
      { allowLoopback: true, loopbackApiKey: "official-key" },
    ];
    for (const entry of cases) {
      const request = vi.fn(async () => completion({}));
      const result = await requestDeepSeekAdvisorTurn({
        ...baseInput,
        apiKey: "official-key",
        loopbackApiKey: entry.loopbackApiKey,
        allowLoopback: entry.allowLoopback,
        endpoint: loopbackEndpoint,
        request: request as unknown as typeof fetch,
      });
      expect(result.reply).toBeNull();
      expect(result.diagnostic.failureStage).toBe(
        "LOOPBACK_KEY_REJECTED",
      );
      expect(request).not.toHaveBeenCalled();
    }
  });

  it("keeps the official endpoint rejected when the official key is missing", async () => {
    const request = vi.fn(async () => completion({}));
    const result = await requestDeepSeekAdvisorTurn({
      ...baseInput,
      apiKey: undefined,
      request: request as unknown as typeof fetch,
    });
    expect(result.reply).toBeNull();
    expect(result.diagnostic.failureStage).toBe("SKIPPED_MISSING_KEY");
    expect(request).not.toHaveBeenCalled();
  });

  it("resolves only official HTTPS or enabled loopback targets", () => {
    expect(
      resolveDeepSeekAdvisorTarget({ officialApiKey: "official-key" }),
    ).toMatchObject({ kind: "OFFICIAL" });
    expect(
      resolveDeepSeekAdvisorTarget({
        endpoint: "http://localhost:3641/chat/completions",
        allowLoopback: true,
        loopbackApiKey: "loopback-key",
      }),
    ).toMatchObject({ kind: "LOOPBACK" });
    expect(
      resolveDeepSeekAdvisorTarget({
        endpoint: "http://[::1]:3641/chat/completions",
        allowLoopback: true,
        loopbackApiKey: "loopback-key",
      }),
    ).toMatchObject({ kind: "LOOPBACK" });
    expect(
      resolveDeepSeekAdvisorTarget({
        endpoint: "https://api.deepseek.com/v1/chat/completions",
        officialApiKey: "official-key",
      }).kind,
    ).toBe("REJECTED");
    expect(
      resolveDeepSeekAdvisorTarget({
        endpoint: "http://192.168.1.10:3641/chat/completions",
        allowLoopback: true,
        loopbackApiKey: "loopback-key",
      }).kind,
    ).toBe("REJECTED");
  });
});
