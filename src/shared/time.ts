export function compactRelativeTime(createdAt: number): string {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - createdAt);

  if (diff < 60) {
    return "now";
  }
  if (diff < 3600) {
    return `${Math.floor(diff / 60)}m`;
  }
  if (diff < 86_400) {
    return `${Math.floor(diff / 3600)}h`;
  }
  if (diff < 2_592_000) {
    return `${Math.floor(diff / 86_400)}d`;
  }
  if (diff < 31_536_000) {
    return `${Math.floor(diff / 2_592_000)}mo`;
  }

  return `${Math.floor(diff / 31_536_000)}y`;
}

export function relativeTime(createdAt: number): string {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - createdAt);

  if (diff < 60) {
    return "just now";
  }
  if (diff < 3600) {
    const minutes = Math.floor(diff / 60);
    return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  }
  if (diff < 86_400) {
    const hours = Math.floor(diff / 3600);
    return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  }
  if (diff < 2_592_000) {
    const days = Math.floor(diff / 86_400);
    return `${days} day${days === 1 ? "" : "s"} ago`;
  }
  if (diff < 31_536_000) {
    const months = Math.floor(diff / 2_592_000);
    return `${months} month${months === 1 ? "" : "s"} ago`;
  }

  const years = Math.floor(diff / 31_536_000);
  return `${years} year${years === 1 ? "" : "s"} ago`;
}
