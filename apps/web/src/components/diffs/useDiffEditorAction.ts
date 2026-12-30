import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { resolveFileContextMenuAbsolutePath } from "~/fileContextMenu";
import { serverEnvironment } from "~/state/server";
import { getOpenInIconClass, useEditorLauncher } from "../chat/useEditorLauncher";

export function useDiffEditorAction(
  environmentId: EnvironmentId | null,
  workspaceRoot: string | undefined,
  repositoryRoot: string | undefined,
) {
  const gt = useGT();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const { resolveOptions, canOpenEditor, open } = useEditorLauncher(
    environmentId,
    serverConfig?.availableEditors ?? [],
    true,
  );
  const { primaryOption } = resolveOptions();

  return (filePath: string) => {
    if (environmentId === null || workspaceRoot === undefined || primaryOption === null)
      return null;
    const absolutePath = resolveFileContextMenuAbsolutePath({
      environmentId,
      filePath,
      workspaceRoot,
      repositoryRoot,
    });
    if (absolutePath === null) return null;
    return {
      Icon: primaryOption.Icon,
      label: gt`Open in ${{ editor: primaryOption.label }}`,
      iconClassName: getOpenInIconClass(primaryOption.kind),
      disabled: !canOpenEditor,
      onOpen: () => {
        void open(null, absolutePath, true);
      },
    };
  };
}
