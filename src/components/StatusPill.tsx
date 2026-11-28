export function StatusPill({ status }: { status: string }) {
  const normalized = status.replaceAll("-", " ").toLowerCase();
  const tone = [
    "optimal",
    "improving",
    "active",
    "connected",
    "completed",
    "goal met",
    "above baseline",
  ].includes(normalized)
    ? "good"
    : ["declining", "error", "key rejected", "below baseline"].includes(normalized)
      ? "bad"
      : ["well above usual", "above usual", "rate limited", "syncing", "not configured"].includes(normalized)
        ? "warning"
        : "neutral";
  return (
    <span className={`status-pill status-${tone}`}>
      <span aria-hidden="true" />
      {normalized}
    </span>
  );
}
