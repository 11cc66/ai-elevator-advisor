export function fulfillmentAttachmentsEnabled() {
  return process.env.FULFILLMENT_INTERNAL_ATTACHMENTS === "true";
}
