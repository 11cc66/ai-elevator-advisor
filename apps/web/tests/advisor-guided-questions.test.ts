import { describe, expect, it } from "vitest";

import { getGuidedQuestions } from "../src/modules/advisor/guided-questions";

describe("guided advisor questions", () => {
  it("does not ask for facts already recorded and keeps stop count separate from building floors", () => {
    const questions = getGuidedQuestions(
      { buildingUse: "住宅", floorCount: 8, budgetMax: 360_000 },
      ["buildingHeightOrFloorHeight", "externalInstallationAllowed"],
    );
    expect(questions.map((question) => question.id)).toEqual([
      "buildingHeightOrFloorHeight", "externalInstallationAllowed", "stopCount",
    ]);
    expect(questions.at(-1)?.choices).toContainEqual({
      id: "stops-7", label: "7 站", fields: { stopCount: 7 },
    });
  });

  it("captures an outside location as an optional customer note and preserves other site facts", () => {
    const questions = getGuidedQuestions(
      { externalInstallationAllowed: true, siteConditions: "附近有树" },
      [],
    );
    expect(questions[0]).toMatchObject({ id: "installationPosition", optional: true });
    expect(questions[0]?.choices[0]?.fields).toEqual({
      siteConditions: "附近有树\n客户安装位置意向：建筑正面（主要入口一侧）",
    });
    expect(getGuidedQuestions({ externalInstallationAllowed: false }, [])).toEqual([]);
  });
});
