import { describe, expect, it } from "vitest";

import {
  calculateQuoteDraftTotals,
  normalizeQuoteDraftLines,
  parseYuanToMinor,
  QuoteDraftValidationError,
} from "../src/modules/mvp/quote-draft";

describe("quote draft server calculation", () => {
  it("parses yuan strings into integer minor units", () => {
    expect(parseYuanToMinor("330000")).toBe(33_000_000);
    expect(parseYuanToMinor("0.01")).toBe(1);
    expect(parseYuanToMinor("9999999.99")).toBe(999_999_999);
  });

  it("rejects excess precision and malformed amounts", () => {
    expect(() => parseYuanToMinor("1.234")).toThrow(
      QuoteDraftValidationError,
    );
    expect(() => parseYuanToMinor("01")).toThrow(
      QuoteDraftValidationError,
    );
    expect(() => parseYuanToMinor("-1")).toThrow(
      QuoteDraftValidationError,
    );
  });

  it("normalizes all four categories in stable display order", () => {
    const lines = normalizeQuoteDraftLines([
      { category: "TAX", description: "增值税", amountYuan: "1000" },
      {
        category: "CIVIL_SHAFT",
        description: "井道土建配合",
        amountYuan: "20000",
      },
      {
        category: "INSTALLATION",
        description: "安装调试",
        amountYuan: "40000",
      },
      {
        category: "EQUIPMENT",
        description: "演示电梯设备",
        amountYuan: "300000",
      },
    ]);
    expect(lines.map((line) => line.category)).toEqual([
      "EQUIPMENT",
      "INSTALLATION",
      "CIVIL_SHAFT",
      "TAX",
    ]);
    expect(calculateQuoteDraftTotals(lines)).toEqual({
      subtotalAmountMinor: 36_000_000,
      taxAmountMinor: 100_000,
      totalAmountMinor: 36_100_000,
    });
  });

  it("rejects duplicate or missing categories", () => {
    expect(() =>
      normalizeQuoteDraftLines([
        { category: "EQUIPMENT", description: "设备", amountYuan: "1" },
        { category: "EQUIPMENT", description: "设备", amountYuan: "1" },
        { category: "INSTALLATION", description: "安装", amountYuan: "1" },
        { category: "TAX", description: "税", amountYuan: "1" },
      ]),
    ).toThrow(QuoteDraftValidationError);

    expect(() =>
      normalizeQuoteDraftLines([
        { category: "EQUIPMENT", description: "设备", amountYuan: "1" },
        { category: "INSTALLATION", description: "安装", amountYuan: "1" },
        { category: "CIVIL_SHAFT", description: "土建", amountYuan: "1" },
        { category: "CIVIL_SHAFT", description: "土建", amountYuan: "1" },
      ]),
    ).toThrow(QuoteDraftValidationError);
  });

  it("allows the maximum persisted total after bigint aggregation", () => {
    expect(
      calculateQuoteDraftTotals([
        {
          category: "EQUIPMENT",
          description: "设备",
          amountMinor: 999_999_999,
          sortOrder: 1,
        },
        {
          category: "INSTALLATION",
          description: "安装",
          amountMinor: 999_999_999,
          sortOrder: 2,
        },
        {
          category: "CIVIL_SHAFT",
          description: "土建",
          amountMinor: 0,
          sortOrder: 3,
        },
        {
          category: "TAX",
          description: "税费",
          amountMinor: 2,
          sortOrder: 4,
        },
      ]),
    ).toEqual({
      subtotalAmountMinor: 1_999_999_998,
      taxAmountMinor: 2,
      totalAmountMinor: 2_000_000_000,
    });
  });

  it("rejects an over-limit total after bigint aggregation", () => {
    expect(() =>
      calculateQuoteDraftTotals([
        {
          category: "EQUIPMENT",
          description: "设备",
          amountMinor: 999_999_999,
          sortOrder: 1,
        },
        {
          category: "INSTALLATION",
          description: "安装",
          amountMinor: 999_999_999,
          sortOrder: 2,
        },
        {
          category: "CIVIL_SHAFT",
          description: "土建",
          amountMinor: 1,
          sortOrder: 3,
        },
        {
          category: "TAX",
          description: "税费",
          amountMinor: 2,
          sortOrder: 4,
        },
      ]),
    ).toThrow(QuoteDraftValidationError);
  });
});

