import { useMessages } from "gt-react";
import type { FileDiffMetadata } from "@pierre/diffs";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestDiffResult, PullRequestRef } from "@t3tools/contracts/pullRequest";
import { RegistryContext } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useContext, useEffect, useState } from "react";

import { getRenderablePatch, resolveFileDiffPath } from "~/lib/diffRendering";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";

import { pullRequestReviewKey } from "../pullRequestReviewStore";

interface LoadedDiff {
  readonly key: string;
  readonly cursor: string | null;
  readonly done: boolean;
  readonly files: ReadonlyMap<string, FileDiffMetadata>;
}

const NO_FILES: ReadonlyMap<string, FileDiffMetadata> = new Map();
const snapshots = new WeakMap<
  FileDiffMetadata,
  Pick<PullRequestDiffResult, "headSha" | "baseSha">
>();
export function guideDiffSnapshot(file: FileDiffMetadata) {
  return snapshots.get(file);
}

export function useGuideDiffFiles({
  environmentId,
  reference,
  revisionKey,
  wantedPaths,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  revisionKey: string;
  wantedPaths: ReadonlyArray<string>;
}) {
  const key = `${environmentId}:${pullRequestReviewKey(reference)}:${revisionKey}`;
  const [loaded, setLoaded] = useState<LoadedDiff>({
    key,
    cursor: null,
    done: false,
    files: NO_FILES,
  });
  const current: LoadedDiff =
    loaded.key === key ? loaded : { key, cursor: null, done: false, files: NO_FILES };
  const registry = useContext(RegistryContext);
  const missing = wantedPaths.some((path) => !current.files.has(path));
  const loading = missing && !current.done;
  const query = useEnvironmentQuery(
    loading
      ? pullRequestEnvironment.diff({
          environmentId,
          input: {
            ...reference,
            cacheHeadSha: revisionKey,
            ...(current.cursor === null ? {} : { cursor: current.cursor }),
          },
        })
      : null,
    useMessages(),
  );

  const data = query.data;
  const { isPending, isSuccess } = query;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retains asynchronous guide diff pages
  useEffect(() => {
    if (!loading) return;
    let next = current;
    // Batch settled pages without render-phase updates, even for long cached chains.
    while (!next.done && wantedPaths.some((path) => !next.files.has(path))) {
      const atom = pullRequestEnvironment.diff({
        environmentId,
        input: {
          ...reference,
          cacheHeadSha: revisionKey,
          ...(next.cursor === null ? {} : { cursor: next.cursor }),
        },
      });
      const result = registry.get(atom);
      if (next === current && (isPending || !isSuccess || data === null)) break;
      if (result.waiting || !AsyncResult.isSuccess(result)) break;
      const page = result.value;
      const parsed = getRenderablePatch(
        page.patch,
        `pull-request-guide:${key}:${next.cursor ?? "first"}`,
      );
      const files = new Map(next.files);
      if (parsed?.kind === "files") {
        for (const file of parsed.files) {
          files.set(resolveFileDiffPath(file), file);
          snapshots.set(file, { headSha: page.headSha, baseSha: page.baseSha });
        }
      }
      // A host repeating its cursor would otherwise reread the same settled page forever.
      const done = page.nextCursor === null || page.nextCursor === next.cursor;
      next = { key, cursor: page.nextCursor, done, files };
    }
    if (next !== current) {
      // oxlint-disable-next-line react/set-state-in-effect -- Retain asynchronous query pages after advancing or unsubscribing.
      setLoaded(next);
    }
  }, [
    current,
    data,
    environmentId,
    isPending,
    isSuccess,
    key,
    loading,
    reference,
    registry,
    revisionKey,
    wantedPaths,
  ]);

  return {
    files: current.files,
    loading: loading && query.error === null,
    error: loading ? query.error : null,
    retry: query.refresh,
  };
}
