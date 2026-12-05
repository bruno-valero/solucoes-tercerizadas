export function IconePortal() {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" />
      <ellipse cx="12" cy="12" rx="4" ry="8.5" />
      <path d="M3.5 12h17" />
    </svg>
  );
}

export function IconeBase() {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <ellipse cx="12" cy="6" rx="8" ry="3" />
      <path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
    </svg>
  );
}

export function OrigemDoDado({ origem, rotulo }: { origem: "portal" | "base"; rotulo?: string }) {
  const portal = origem === "portal";
  return (
    <span className="origem-do-dado">
      {portal ? <IconePortal /> : <IconeBase />}
      <span>{rotulo ?? (portal ? "Portal" : "Base")}</span>
    </span>
  );
}
