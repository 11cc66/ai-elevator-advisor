import type { Page } from "@playwright/test";

export async function openCustomerSelectionDetails(page: Page, runId?: string) {
  if (runId) {
    const history = page.locator(`[data-selection-history="${runId}"]:not([open]) > summary`);
    if (await history.count()) {
      const list = page.locator("[data-selection-history-list]:not([open]) > summary");
      if (await list.count()) await list.click();
      await history.click();
    }
  }
  const section = page.locator(runId
    ? `[data-selection-run-id="${runId}"]`
    : '[data-selection-current="true"]');
  const details = section.locator("[data-selection-technical-details]");
  await details.waitFor({ state: "visible" });
  if (!(await details.evaluate((element: HTMLDetailsElement) => element.open))) {
    await details.locator(":scope > summary").click();
  }
}
