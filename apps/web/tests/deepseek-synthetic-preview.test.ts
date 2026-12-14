import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isBudgetAnswerUndecided,
  previewSyntheticAdvisorQuestion,
  readShortBudgetMax,
} from "../src/modules/advisor/deepseek-synthetic-preview";

const liveConfig = {
  live: true,
  apiKey: "unit-test-key",
  budgetStatus: "provided" as const,
};
const naturalReply =
  "已收到你的预算上限。请核对页面上单独显示的识别结果。";
const realVerifiedReply =
  "已收到你的预算上限，请核对页面单独显示的识别结果。";

function completion(content: string | null, finishReason = "stop") {
  return Response.json({
    choices: [
      {
        finish_reason: finishReason,
        message: { role: "assistant", content },
      },
    ],
  });
}

afterEach(() => vi.restoreAllMocks());

describe("short budget answers", () => {
  it.each([
    ["是350000", 350_000],
    ["最高36万", 360_000],
    ["预算可以按45万", 450_000],
    ["预算上限50万元", 500_000],
    ["预算控制在50万", 500_000],
    ["预算不超过50万", 500_000],
    ["预算不能超过50万", 500_000],
    ["设备与安装总预算不超过60万", 600_000],
    ["五十万", 500_000],
    ["350000元", 350_000],
    ["预算35万。", 350_000],
  ] as const)("parses explicit short statement %s", (answer, expected) => {
    expect(readShortBudgetMax(answer)).toBe(expected);
  });

  it.each([
    "不确定",
    "预算还没定",
    "预算不是50万",
    "预算不要50万",
    "预算50万但还不确定",
    "预算大概50万",
    "预算50万吗？",
    "预算50万还是60万",
    "如果预算50万",
    "最高36万吗？",
    "最高36万但还不确定",
    "最高36万还是40万",
    "外装可以吗？",
  ])("does not parse unsafe or ambiguous short answer %s", (answer) => {
    expect(readShortBudgetMax(answer)).toBeUndefined();
  });

  it("does not treat a bare small number as a yuan budget", () => {
    expect(readShortBudgetMax("35")).toBeUndefined();
  });

  it("accepts a full unitless amount only at the yuan magnitude", () => {
    expect(readShortBudgetMax("400000")).toBe(400_000);
  });

  it.each([
    ["预算还没定", true],
    ["预算不确定", true],
    ["预算50万", false],
    ["预算可以按45万", false],
  ] as const)("classifies undecided answer %s", (answer, expected) => {
    expect(isBudgetAnswerUndecided(answer)).toBe(expected);
  });
});

describe("DeepSeek synthetic budget guidance", () => {
  it("defaults to the local reply even with a key present", async () => {
    const request = vi.fn<typeof fetch>();
    const result = await previewSyntheticAdvisorQuestion(
      { ...liveConfig, live: false },
      request,
    );

    expect(result).toMatchObject({
      dataClassification: "DEMO_MOCK",
      scenario: "OLD_BUILDING_ADDITION",
      source: "MOCK",
      reason: "disabled",
      missingFields: [],
      question: "收到，预算上限已识别。请核对页面显示的金额。",
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("does not call the API without a configured test key", async () => {
    const request = vi.fn<typeof fetch>();
    const result = await previewSyntheticAdvisorQuestion(
      { ...liveConfig, apiKey: " " },
      request,
    );

    expect(result).toMatchObject({ source: "MOCK", reason: "missing_key" });
    expect(request).not.toHaveBeenCalled();
  });

  it("accepts the natural reply while sending only synthetic budget context", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(completion(JSON.stringify({ reply: naturalReply })));
    const result = await previewSyntheticAdvisorQuestion(liveConfig, request);

    expect(request).toHaveBeenCalledOnce();
    const [url, init] = request.mock.lastCall ?? [];
    expect(url).toBe("https://api.deepseek.com/chat/completions");
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: "Bearer unit-test-key",
        "Content-Type": "application/json",
      },
      signal: expect.any(AbortSignal),
    });
    const body = JSON.parse(String(init?.body)) as {
      model: string;
      thinking: { type: string };
      response_format: { type: string };
      max_tokens: number;
      messages: Array<{ role: string; content: string }>;
    };
    expect(body).toMatchObject({
      model: "deepseek-flash",
      thinking: { type: "disabled" },
      response_format: { type: "json_object" },
      max_tokens: 128,
    });
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0]?.role).toBe("system");
    expect(body.messages[0]?.content).toContain("不要给出金额");
    expect(JSON.parse(body.messages[1]?.content ?? "null")).toEqual({
      dataClassification: "DEMO_MOCK",
      scenario: "OLD_BUILDING_ADDITION",
      missingFields: [],
      budgetStatus: "provided",
    });
    expect(String(init?.body)).not.toContain("unit-test-key");
    expect(String(init?.body)).not.toContain("350000");
    expect(result).toMatchObject({
      source: "DEEPSEEK",
      missingFields: [],
      question: naturalReply,
    });
  });

  it("keeps the verified real confirmation phrasing as a positive case", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        completion(JSON.stringify({ reply: realVerifiedReply })),
      );
    const result = await previewSyntheticAdvisorQuestion(liveConfig, request);

    expect(result).toMatchObject({
      source: "DEEPSEEK",
      missingFields: [],
      question: realVerifiedReply,
    });
  });

  it.each([
    [
      "separate acknowledgement and confirmation",
      "收到，预算上限已识别。请核对页面显示的金额。",
    ],
    [
      "ASCII punctuation variant",
      "已收到你的预算上限, 请核对页面显示的识别结果.",
    ],
    [
      "Chinese semicolon variant",
      "已收到您的预算上限；请核对页面上的预算金额！",
    ],
  ] as const)(
    "accepts limited wording and punctuation variant: %s",
    async (_label, reply) => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValue(completion(JSON.stringify({ reply })));
      const result = await previewSyntheticAdvisorQuestion(liveConfig, request);

      expect(result).toMatchObject({
        source: "DEEPSEEK",
        missingFields: [],
        question: reply,
      });
    },
  );

  it.each([
    ["empty content", "  ", "stop"],
    ["null content", null, "stop"],
    ["malformed JSON", "{", "stop"],
    ["truncated completion", JSON.stringify({ reply: naturalReply }), "length"],
    [
      "extra budget field",
      JSON.stringify({ reply: naturalReply, budgetMax: 900_000 }),
      "stop",
    ],
    [
      "amount in reply",
      JSON.stringify({
        reply: "已收到你的预算上限350000元。请核对页面显示的识别结果。",
      }),
      "stop",
    ],
    [
      "question in provided reply",
      JSON.stringify({
        reply: "已收到你的预算上限。请核对页面显示的识别结果吗？",
      }),
      "stop",
    ],
    [
      "unsafe suggestion",
      JSON.stringify({
        reply: "已收到你的预算上限。请核对页面金额，建议选择该型号。",
      }),
      "stop",
    ],
    [
      "questionless repeated budget request",
      JSON.stringify({
        reply: "已收到并确认预算上限。请告知您的最高预算。",
      }),
      "stop",
    ],
    [
      "questionless supplement budget request",
      JSON.stringify({
        reply: "已收到并确认预算上限。请再次补充您的最高预算。",
      }),
      "stop",
    ],
    [
      "questionless budget amount request",
      JSON.stringify({
        reply: "预算已确认。请说明您的预算上限是多少。",
      }),
      "stop",
    ],
    [
      "extra budget request after page check",
      JSON.stringify({
        reply:
          "已收到你的预算上限，请核对页面显示的识别结果。请把预算再告诉我。",
      }),
      "stop",
    ],
    [
      "page check followed by asking to state the budget",
      JSON.stringify({
        reply: "已收到你的预算上限。请核对页面后报出预算。",
      }),
      "stop",
    ],
    [
      "extra general follow-up after page check",
      JSON.stringify({
        reply:
          "已收到你的预算上限。请核对页面显示的识别结果，如有疑问请告知。",
      }),
      "stop",
    ],
    [
      "budget placed before the repeat request verb",
      JSON.stringify({
        reply: "已收到你的预算上限。预算请再告诉我。",
      }),
      "stop",
    ],
    [
      "questionless repeated request after page check",
      JSON.stringify({
        reply: "已收到你的预算上限。请再告诉我预算。",
      }),
      "stop",
    ],
    [
      "budget request without page check",
      JSON.stringify({
        reply: "已收到你的预算上限。预算请补充一下。",
      }),
      "stop",
    ],
    [
      "confirmation without budget semantics",
      JSON.stringify({
        reply: "已收到。请核对页面显示的识别结果。",
      }),
      "stop",
    ],
    [
      "extra follow-up sentence after page check",
      JSON.stringify({
        reply:
          "已收到你的预算上限。请核对页面显示的识别结果。还需要确认其他信息。",
      }),
      "stop",
    ],
  ] as const)("falls back for %s", async (_label, content, finishReason) => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(completion(content, finishReason));
    const result = await previewSyntheticAdvisorQuestion(liveConfig, request);

    expect(result).toMatchObject({
      source: "MOCK",
      reason: "invalid_response",
      question: "收到，预算上限已识别。请核对页面显示的金额。",
    });
  });

  it("falls back on a malformed provider response body", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("<html>"));
    const result = await previewSyntheticAdvisorQuestion(liveConfig, request);

    expect(result).toMatchObject({
      source: "MOCK",
      reason: "invalid_response",
    });
  });

  it.each([
    [401, "provider_error"],
    [429, "rate_limited"],
    [503, "provider_error"],
  ] as const)(
    "returns a local reply for HTTP %s without exposing the provider body",
    async (status, reason) => {
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("private response detail", { status }));
      const result = await previewSyntheticAdvisorQuestion(liveConfig, request);

      expect(result).toMatchObject({ source: "MOCK", reason });
      expect(JSON.stringify(result)).not.toContain("private response detail");
      expect(request).toHaveBeenCalledOnce();
    },
  );

  it("falls back after a network error without leaking or retrying with credentials", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("unit-test-key"));
    const result = await previewSyntheticAdvisorQuestion(liveConfig, request);

    expect(result).toMatchObject({
      source: "MOCK",
      reason: "provider_error",
    });
    expect(JSON.stringify(result)).not.toContain(liveConfig.apiKey);
    expect(request).toHaveBeenCalledOnce();
  });

  it("applies the timeout through response body reading", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(controller.signal);
    const request = vi
      .fn<typeof fetch>()
      .mockImplementation(async (_url, init) => {
        expect(init?.signal).toBe(controller.signal);
        return new Response(
          new ReadableStream({
            start(stream) {
              controller.signal.addEventListener(
                "abort",
                () => {
                  stream.error(controller.signal.reason);
                },
                { once: true },
              );
              queueMicrotask(() => {
                controller.abort(
                  new DOMException("Timed out", "TimeoutError"),
                );
              });
            },
          }),
        );
      });
    const result = await previewSyntheticAdvisorQuestion(liveConfig, request);

    expect(AbortSignal.timeout).toHaveBeenCalledWith(8_000);
    expect(result).toMatchObject({
      source: "MOCK",
      reason: "timeout",
    });
    expect(request).toHaveBeenCalledOnce();
  });

  it("accepts a controlled undecided reply and a controlled budget question", async () => {
    const undecidedRequest = vi.fn<typeof fetch>().mockResolvedValue(
      completion(
        JSON.stringify({
          reply: "明白，预算可以先保留待确认，确定后再补充即可。",
        }),
      ),
    );
    const undecided = await previewSyntheticAdvisorQuestion(
      { ...liveConfig, budgetStatus: "undecided" },
      undecidedRequest,
    );
    expect(undecided).toMatchObject({
      source: "DEEPSEEK",
      missingFields: ["budgetMax"],
    });

    const question = "方便明确一下设备和安装的最高预算上限吗？";
    const questionRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValue(completion(JSON.stringify({ reply: question })));
    const clarification = await previewSyntheticAdvisorQuestion(
      { ...liveConfig, budgetStatus: "needs_clarification" },
      questionRequest,
    );
    expect(clarification).toMatchObject({
      source: "DEEPSEEK",
      missingFields: ["budgetMax"],
      question,
    });
  });

  it("rejects replies whose question form does not match the budget status", async () => {
    const statementRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        completion(
          JSON.stringify({
            reply: "方便明确一下设备和安装的最高预算吗？",
          }),
        ),
      );
    await expect(
      previewSyntheticAdvisorQuestion(
        { ...liveConfig, budgetStatus: "undecided" },
        statementRequest,
      ),
    ).resolves.toMatchObject({
      source: "MOCK",
      reason: "invalid_response",
    });

    const questionRequest = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        completion(
          JSON.stringify({
            reply: "请补充设备和安装的最高预算。",
          }),
        ),
      );
    await expect(
      previewSyntheticAdvisorQuestion(
        { ...liveConfig, budgetStatus: "needs_clarification" },
        questionRequest,
      ),
    ).resolves.toMatchObject({
      source: "MOCK",
      reason: "invalid_response",
    });
  });
});
