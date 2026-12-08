export const BUSINESS_TIME_ZONE = "Asia/Shanghai";

const businessDateTimeFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function formatParts(value: Date | string | number): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return "时间不可用";
  }

  const parts = new Map(
    businessDateTimeFormatter
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return [
    `${parts.get("year") ?? "0000"}/${parts.get("month") ?? "00"}/${
      parts.get("day") ?? "00"
    }`,
    `${parts.get("hour") ?? "00"}:${parts.get("minute") ?? "00"}:${
      parts.get("second") ?? "00"
    }`,
  ].join(" ");
}

export function formatBusinessDateTime(
  value: Date | string | number,
): string {
  return formatParts(value);
}

export function formatBusinessDateTimeLabel(
  value: Date | string | number,
): string {
  const formatted = formatParts(value);
  return formatted === "时间不可用"
    ? formatted
    : `北京时间 ${formatted}`;
}
