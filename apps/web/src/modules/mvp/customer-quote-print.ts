import type { CustomerPublishedQuote } from "./sales-command-claim";
import type { CustomerQuotePublicationReadState } from "./quote-draft-service";

type QuoteLineCategory = CustomerPublishedQuote["lines"][number]["category"];

const quoteLineCategoryLabels = {
  EQUIPMENT: "设备费用",
  INSTALLATION: "安装费用",
  CIVIL_SHAFT: "土建或井道费用",
  TAX: "税费",
} satisfies Record<QuoteLineCategory, string>;

export type CustomerQuotePrintResolution =
  | {
      state: "PRINTABLE";
      quote: CustomerPublishedQuote;
    }
  | {
      state: "STALE_VERSION";
      quote: null;
    }
  | {
      state: "UNAVAILABLE";
      quote: null;
    };

export function resolveCustomerQuotePrintView(input: {
  projectId: string;
  publicationId: string;
  publicationState: CustomerQuotePublicationReadState;
}): CustomerQuotePrintResolution {
  if (input.publicationState.state !== "PUBLISHED") {
    return { state: "UNAVAILABLE", quote: null };
  }

  const quote = input.publicationState.quote;
  if (
    quote.projectId !== input.projectId ||
    quote.publicationId !== input.publicationId
  ) {
    return { state: "STALE_VERSION", quote: null };
  }

  return { state: "PRINTABLE", quote };
}

export function buildCustomerQuotePrintHref(
  projectId: string,
  publicationId: string,
): string {
  return (
    `/projects/${encodeURIComponent(projectId)}/quotes/` +
    `${encodeURIComponent(publicationId)}/print`
  );
}

export function getCustomerQuoteLineCategoryLabel(
  category: QuoteLineCategory,
): string {
  return quoteLineCategoryLabels[category];
}

export function isCustomerQuoteExpired(
  validUntil: Date,
  now: Date = new Date(),
): boolean {
  return validUntil.getTime() < now.getTime();
}
