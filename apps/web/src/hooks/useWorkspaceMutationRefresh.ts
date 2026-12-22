import { useEffect, useRef } from "react";

function workspaceMutationRefreshToken(
  resourceKey: string,
  mutationId: string | null,
): string | null {
  return mutationId === null ? null : `${resourceKey}\u0000${mutationId}`;
}

export function useWorkspaceMutationRefresh(input: {
  readonly enabled?: boolean;
  readonly mutationId: string | null;
  /** Immutable snapshots only need refreshing after an explicit mutation while mounted. */
  readonly refreshOnResourceChange?: boolean;
  readonly refresh: () => void;
  readonly resourceKey: string;
}): void {
  const {
    enabled = true,
    mutationId,
    refresh,
    refreshOnResourceChange = true,
    resourceKey,
  } = input;
  const token = workspaceMutationRefreshToken(resourceKey, mutationId);
  // The resource is read fresh on mount, so the mutation it mounts under needs no refresh.
  const handledTokenRef = useRef(enabled ? token : null);
  const resourceKeyRef = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refetches the resource once per new workspace mutation token
  useEffect(() => {
    if (!enabled) return;
    const resourceChanged = resourceKeyRef.current !== resourceKey;
    resourceKeyRef.current = resourceKey;
    if (token === null || token === handledTokenRef.current) return;
    handledTokenRef.current = token;
    if (resourceChanged && !refreshOnResourceChange) return;
    refresh();
  }, [enabled, refresh, refreshOnResourceChange, resourceKey, token]);
}
