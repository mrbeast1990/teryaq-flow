const clock = new Intl.DateTimeFormat("ar-LY", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZone: "UTC",
});

// Item_Add is a Tripoli wall clock. The SQL driver labels it Z in details,
// while the list sends SQL style 120. Preserve the clock in both encodings.
export function formatMovementTime(value?: string | null) {
  const match = /^(\d{4}-\d{2}-\d{2})[T ]((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.\d+)?Z?$/.exec(value ?? "");
  if (!match || match[2] === "00:00:00") return null;
  const date = new Date(`${match[1]}T${match[2]}Z`);
  return Number.isFinite(date.getTime()) ? clock.format(date) : null;
}
