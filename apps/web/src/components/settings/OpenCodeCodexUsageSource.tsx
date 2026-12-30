import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useGT } from "gt-react";

import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { ManagedControl } from "../ManagedPolicy";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";

/** Picks the Codex provider whose subscription limits OpenCode threads show. */
export function OpenCodeCodexUsageSource({
  config,
  environmentId,
  managedReason,
  onChange,
}: {
  readonly config: unknown;
  readonly environmentId: EnvironmentId;
  readonly managedReason?: string | undefined;
  readonly onChange: (config: Record<string, unknown>) => void;
}) {
  const gt = useGT();
  const codex = useAtomValue(providersIgnoringCheckedAtAtom(environmentId)).filter(
    (provider) => provider.driver === "codex",
  );
  const saved =
    config !== null && typeof config === "object" && "codexUsageSource" in config
      ? config.codexUsageSource
      : undefined;
  const source =
    typeof saved === "string"
      ? saved
      : saved === null
        ? ""
        : codex.length === 1
          ? codex[0]?.instanceId
          : undefined;

  const label = gt`Codex usage source`;
  const none = gt`None`;
  const instanceLabel = (provider: ServerProvider) =>
    provider.displayName ?? (provider.instanceId === "codex" ? "Codex" : provider.instanceId);
  const selected = codex.find((provider) => provider.instanceId === source);
  return (
    <SettingsRow
      title={label}
      control={
        <ManagedControl reason={managedReason}>
          <Select
            value={source ?? null}
            onValueChange={(value) => {
              if (typeof value !== "string") return;
              onChange({
                ...(config !== null && typeof config === "object" ? config : {}),
                codexUsageSource: value || null,
              });
            }}
          >
            <SelectTrigger size="sm" aria-label={label}>
              <SelectValue>{selected ? instanceLabel(selected) : source || none}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              <SelectItem value="">{none}</SelectItem>
              {codex.map((provider) => (
                <SelectItem key={provider.instanceId} value={provider.instanceId}>
                  {instanceLabel(provider)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </ManagedControl>
      }
    />
  );
}
