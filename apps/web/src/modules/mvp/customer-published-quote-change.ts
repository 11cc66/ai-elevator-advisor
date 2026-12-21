import {
  buildQuoteVersionChanges,
  type QuoteVersionChanges,
} from "./quote-revision-diff";
import type { CustomerPublishedQuote } from "./sales-command-claim";

export interface CustomerPublishedQuoteChange {
  change: QuoteVersionChanges;
  sourceVersion: number;
}

export function buildCustomerPublishedQuoteChange(
  quote: CustomerPublishedQuote | null,
): CustomerPublishedQuoteChange | null {
  if (!quote?.revisionSourceVersion) {
    return null;
  }
  return {
    change: buildQuoteVersionChanges({
      sourceVersion: quote.revisionSourceVersion,
      currentVersion: {
        version: quote.version,
        scope: quote.scope,
        totalAmountMinor: quote.totalAmountMinor,
        selectedConfiguration: quote.selectedConfiguration,
        lines: quote.lines,
      },
    }),
    sourceVersion: quote.revisionSourceVersion.version,
  };
}
