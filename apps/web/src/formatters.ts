const integerFormatter = new Intl.NumberFormat("en-US");
const decimalFormatter = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});
const metricFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2
});

export function formatUnits(value: number): string {
  return integerFormatter.format(value);
}

export function formatCost(value: number): string {
  return decimalFormatter.format(value);
}

export function formatMetric(value: number): string {
  return metricFormatter.format(value);
}

export function formatDays(value: number | null, emptyLabel = "No stockout projected"): string {
  return value === null ? emptyLabel : `${value.toFixed(1)} days`;
}

export function formatExpiryDays(value: number): string {
  if (value < 0) return `Expired ${Math.abs(value)} days ago`;
  if (value === 0) return "Expires today";
  return `${value} days`;
}

export function shortDate(value: string | null): string {
  if (!value) return "No date";
  return new Date(`${value}T00:00:00Z`).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC"
  });
}

export function longDate(value: string | null): string {
  if (!value) return "N/A";
  return new Date(`${value}T00:00:00Z`).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC"
  });
}
