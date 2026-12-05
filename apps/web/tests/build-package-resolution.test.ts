import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(process.cwd(), "../..");

function readJson(relativePath: string): {
  compilerOptions?: {
    baseUrl?: string;
    paths?: Record<string, string[]>;
  };
} {
  return JSON.parse(
    fs.readFileSync(path.join(repositoryRoot, relativePath), "utf8"),
  ) as {
    compilerOptions?: {
      baseUrl?: string;
      paths?: Record<string, string[]>;
    };
  };
}

describe("workspace package build resolution", () => {
  it("does not alias file-storage to TypeScript source", () => {
    const web = readJson("apps/web/tsconfig.json");
    const worker = readJson("apps/worker/tsconfig.json");

    expect(web.compilerOptions?.paths ?? {}).toEqual({
      "@/*": ["./src/*"],
    });
    expect(worker.compilerOptions?.paths).toBeUndefined();
  });

  it("resolves file-storage through its generated package exports", () => {
    const packageJson = JSON.parse(
      fs.readFileSync(
        path.join(repositoryRoot, "packages/file-storage/package.json"),
        "utf8",
      ),
    ) as {
      main?: string;
      types?: string;
      exports?: {
        "."?: {
          types?: string;
          import?: string;
        };
      };
    };

    expect(packageJson.main).toBe("./dist/index.js");
    expect(packageJson.types).toBe("./dist/index.d.ts");
    expect(packageJson.exports?.["."]).toEqual({
      types: "./dist/index.d.ts",
      import: "./dist/index.js",
    });
  });

  it("does not ask Next to transpile generated workspace packages", () => {
    const source = fs.readFileSync(
      path.join(repositoryRoot, "apps/web/next.config.ts"),
      "utf8",
    );

    expect(source).not.toContain("transpilePackages");
  });
});
