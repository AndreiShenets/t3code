import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestDiffFileContentsInput } from "@t3tools/contracts/pullRequest";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import * as PullRequestDiffLoader from "./pullRequestDiffHttp.ts";
import * as PullRequestRefreshes from "./pullRequestRefreshes.ts";
import { EnvironmentQueryStore } from "./queryPersistence.ts";
import {
  advanceScopedPullRequestRefreshState,
  appendPullRequestRefreshLog,
  createPullRequestEnvironmentAtoms,
  EMPTY_PULL_REQUEST_REFRESH_LOG,
  pullRequestRefreshMatchesList,
  pullRequestRefreshMatchesListStats,
  pullRequestRefreshMatchesRef,
  pullRequestRefreshMatchesStack,
} from "./pullRequests.ts";

it("filters scoped pull request refresh events, handles reconnect gaps, and survives ring wraparound", () => {
  const p1 = ProjectId.make("project-1");
  const p2 = ProjectId.make("project-2");
  const pr1 = { projectId: p1, host: "github.com", repository: "acme/web", number: 1 };
  const pr1WithoutHost = { projectId: p1, repository: "acme/web", number: 1 };
  const pr2 = { projectId: p1, host: "github.com", repository: "acme/web", number: 2 };
  const otherProjectPr = { projectId: p2, host: "github.com", repository: "acme/api", number: 1 };

  const p2Turn = { revision: 1, scope: { projectId: p2 }, reason: "turn" as const };
  const p2TurnPushed = { revision: 1, scope: { projectId: p2 }, reason: "turn-pushed" as const };
  // Known serving project p1 excludes unrelated p2 turns; hostless refs never fall back across projects.
  expect(pullRequestRefreshMatchesRef(p2Turn, pr1, p1)).toBe(false);
  expect(pullRequestRefreshMatchesRef(p2Turn, pr1WithoutHost)).toBe(false);
  // Hosted refs without a known serving project conservatively match project-scoped turns without host info.
  expect(pullRequestRefreshMatchesRef(p2Turn, pr1)).toBe(true);
  expect(pullRequestRefreshMatchesRef(p2Turn, otherProjectPr)).toBe(true);
  // Plain non-push turns skip PR lists; pushed turns refresh only matching lists.
  expect(pullRequestRefreshMatchesList(p2Turn, { projectId: p1 })).toBe(false);
  expect(pullRequestRefreshMatchesList(p2Turn, { projectId: p2 })).toBe(false);
  expect(pullRequestRefreshMatchesList(p2Turn, {})).toBe(false);
  expect(pullRequestRefreshMatchesList(p2TurnPushed, { projectId: p1 })).toBe(false);
  expect(pullRequestRefreshMatchesList(p2TurnPushed, { projectId: p2 })).toBe(true);
  expect(pullRequestRefreshMatchesList(p2TurnPushed, {})).toBe(true);
  expect(pullRequestRefreshMatchesListStats(p2Turn, { refs: [pr1] })).toBe(false);
  expect(pullRequestRefreshMatchesListStats(p2Turn, { refs: [pr1, otherProjectPr] })).toBe(true);

  const pr1Mutation = {
    revision: 2,
    scope: {
      projectId: p1,
      projectIds: [p1],
      repositories: [{ host: "github.com", repository: "acme/web" }],
      reference: pr1,
    },
    reason: "mutation" as const,
  };
  expect(pullRequestRefreshMatchesRef(pr1Mutation, pr1WithoutHost)).toBe(true);
  expect(pullRequestRefreshMatchesRef(pr1Mutation, pr2)).toBe(false);
  expect(pullRequestRefreshMatchesStack(pr1Mutation, pr2)).toBe(true);
  expect(pullRequestRefreshMatchesStack(pr1Mutation, otherProjectPr)).toBe(false);
  expect(pullRequestRefreshMatchesList(pr1Mutation, { projectId: p1 })).toBe(true);
  expect(pullRequestRefreshMatchesList(pr1Mutation, { projectId: p2 })).toBe(false);

  // Two checkouts (p1, p2) sharing github.com/acme/web: both lists refresh on mutation and pushed turn,
  // while an unrelated third project p3 is excluded.
  const p3 = ProjectId.make("project-3");
  const sharedCheckoutMutation = {
    revision: 2,
    scope: {
      projectId: p1,
      projectIds: [p1, p2],
      repositories: [{ host: "github.com", repository: "acme/web" }],
      reference: pr1,
    },
    reason: "mutation" as const,
  };
  expect(pullRequestRefreshMatchesList(sharedCheckoutMutation, { projectId: p2 })).toBe(true);
  expect(pullRequestRefreshMatchesList(sharedCheckoutMutation, { projectIds: [p2, p3] })).toBe(
    true,
  );
  expect(pullRequestRefreshMatchesList(sharedCheckoutMutation, { projectId: p3 })).toBe(false);
  expect(
    pullRequestRefreshMatchesList(sharedCheckoutMutation, { projectId: p2, host: "gitlab.com" }),
  ).toBe(false);

  // Reference-scoped event without repository membership (no projectIds) conservatively refreshes
  // another project's list on the same host so a second checkout cannot go stale.
  const minimalRefMutation = {
    revision: 2,
    scope: { projectId: p1, reference: pr1 },
    reason: "mutation" as const,
  };
  expect(pullRequestRefreshMatchesList(minimalRefMutation, { projectId: p2 })).toBe(true);
  expect(
    pullRequestRefreshMatchesList(minimalRefMutation, { projectId: p2, host: "gitlab.com" }),
  ).toBe(false);

  // Cross-project reference (projectId: p1 naming repo served by p2) matches p2's turn refresh both
  // via scope.repositories and via resolved serving project identity.
  const crossProjectRef = {
    projectId: p1,
    host: "github.com",
    repository: "acme/api",
    number: 7,
  };
  const p2RepoTurn = {
    revision: 3,
    scope: {
      projectId: p2,
      projectIds: [p2],
      repositories: [{ host: "github.com", repository: "acme/api" }],
    },
    reason: "turn" as const,
  };
  expect(pullRequestRefreshMatchesRef(p2RepoTurn, crossProjectRef)).toBe(true);
  expect(pullRequestRefreshMatchesRef(p2RepoTurn, pr1, p1)).toBe(false);
  expect(pullRequestRefreshMatchesRef(p2Turn, crossProjectRef, p2)).toBe(true);
  expect(pullRequestRefreshMatchesRef(p2Turn, pr1, p1)).toBe(false);

  // Ref and stack readers without a known serving project conservatively match same-host project events,
  // exclude other hosts and hostless refs, and narrow once the serving project is known.
  const externalStackRef = {
    projectId: p1,
    host: "github.com",
    repository: "external/oss",
    number: 9,
  };
  const gitlabP3Turn = {
    revision: 4,
    scope: {
      projectId: p3,
      projectIds: [p3],
      repositories: [{ host: "gitlab.com", repository: "acme/ops" }],
    },
    reason: "turn" as const,
  };
  expect(pullRequestRefreshMatchesRef(p2RepoTurn, externalStackRef)).toBe(true);
  expect(pullRequestRefreshMatchesRef(gitlabP3Turn, externalStackRef)).toBe(false);
  expect(pullRequestRefreshMatchesRef(p2RepoTurn, externalStackRef, p1)).toBe(false);
  expect(pullRequestRefreshMatchesRef(p2RepoTurn, externalStackRef, p2)).toBe(true);
  expect(pullRequestRefreshMatchesRef(p2RepoTurn, pr1WithoutHost)).toBe(false);
  expect(pullRequestRefreshMatchesStack(p2RepoTurn, externalStackRef)).toBe(true);
  expect(pullRequestRefreshMatchesStack(gitlabP3Turn, externalStackRef)).toBe(false);
  expect(pullRequestRefreshMatchesStack(p2RepoTurn, externalStackRef, p1)).toBe(false);
  expect(pullRequestRefreshMatchesStack(p2RepoTurn, externalStackRef, p2)).toBe(true);
  expect(pullRequestRefreshMatchesStack(p2RepoTurn, pr1WithoutHost)).toBe(false);

  // Mounted query ignores >64 unrelated events; quiet reconnect replays do not bump revision.
  let log = EMPTY_PULL_REQUEST_REFRESH_LOG;
  let mountedState = advanceScopedPullRequestRefreshState(undefined, log, (event) =>
    pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  for (let revision = 1; revision <= 70; revision += 1) {
    log = appendPullRequestRefreshLog(log, {
      revision,
      scope: { projectId: p2 },
      reason: "turn",
    });
    mountedState = advanceScopedPullRequestRefreshState(mountedState, log, (event) =>
      pullRequestRefreshMatchesRef(event, pr1, p1),
    );
  }
  expect(mountedState.matchingRevision).toBe(0);
  expect(log.evictedRevision).toBeGreaterThan(0);

  const replayed = appendPullRequestRefreshLog(log, {
    revision: 70,
    scope: { projectId: p2 },
    reason: "turn",
  });
  expect(replayed).toBe(log);

  // Idle query whose scannedRevision fell behind evictedRevision safely catches up.
  const idleState = advanceScopedPullRequestRefreshState(
    { scannedRevision: 1, matchingRevision: 0 },
    log,
    (event) => pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  expect(idleState.matchingRevision).toBe(70);

  // Revision gap across a disconnect strips scope to unscoped so missed updates refresh all queries.
  const gapped = appendPullRequestRefreshLog(log, {
    revision: 75,
    scope: { projectId: p2 },
    reason: "turn",
  });
  const afterGap = advanceScopedPullRequestRefreshState(mountedState, gapped, (event) =>
    pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  expect(afterGap.matchingRevision).toBe(75);

  // Server restart resets sequence to 1 (unscoped once), dedupes quiet reconnect replays of 1,
  // and resumes scoped filtering on consecutive revision 2 without refetching unrelated PRs.
  const restarted = appendPullRequestRefreshLog(gapped, {
    revision: 1,
    scope: { projectId: p2 },
    reason: "turn",
  });
  expect(restarted.latestRevision).toBe(76);
  const afterRestart = advanceScopedPullRequestRefreshState(afterGap, restarted, (event) =>
    pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  expect(afterRestart.matchingRevision).toBe(76);

  const replayedAfterRestart = appendPullRequestRefreshLog(restarted, {
    revision: 1,
    scope: { projectId: p2 },
    reason: "turn",
  });
  expect(replayedAfterRestart).toBe(restarted);

  const nextAfterRestart = appendPullRequestRefreshLog(restarted, {
    revision: 2,
    scope: { projectId: p2 },
    reason: "turn",
  });
  expect(nextAfterRestart.latestRevision).toBe(77);
  const afterNext = advanceScopedPullRequestRefreshState(afterRestart, nextAfterRestart, (event) =>
    pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  expect(afterNext.matchingRevision).toBe(76);

  // Revision gap followed by an unscoped plain turn clears `reason` as well as `scope` so mounted
  // lists catch missed mutations, while a consecutive unscoped plain turn still skips lists.
  let listLog = appendPullRequestRefreshLog(EMPTY_PULL_REQUEST_REFRESH_LOG, {
    revision: 1,
    scope: { projectId: p1 },
    reason: "turn",
  });
  let listState = advanceScopedPullRequestRefreshState(undefined, listLog, (event) =>
    pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(listState.matchingRevision).toBe(0);

  listLog = appendPullRequestRefreshLog(listLog, {
    revision: 3,
    reason: "turn",
  });
  listState = advanceScopedPullRequestRefreshState(listState, listLog, (event) =>
    pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(listState.matchingRevision).toBe(3);

  listLog = appendPullRequestRefreshLog(listLog, {
    revision: 4,
    reason: "turn",
  });
  listState = advanceScopedPullRequestRefreshState(listState, listLog, (event) =>
    pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(listState.matchingRevision).toBe(3);

  // Server restart changes `streamId`: even if the replayed revision looks consecutive (`1 -> 2`
  // plain turn after a missed mutation at new rev 1), treat it as unscoped once, preserve quiet
  // reconnect deduplication within the same `streamId`, and resume scoped filtering on rev 3.
  let genLog = appendPullRequestRefreshLog(EMPTY_PULL_REQUEST_REFRESH_LOG, {
    revision: 1,
    streamId: "stream-a",
    scope: { projectId: p1 },
    reason: "turn",
  });
  expect(
    appendPullRequestRefreshLog(genLog, {
      revision: 1,
      streamId: "stream-a",
      scope: { projectId: p1 },
      reason: "turn",
    }),
  ).toBe(genLog);
  let genListState = advanceScopedPullRequestRefreshState(undefined, genLog, (event) =>
    pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(genListState.matchingRevision).toBe(0);

  genLog = appendPullRequestRefreshLog(genLog, {
    revision: 2,
    streamId: "stream-b",
    scope: { projectId: p2 },
    reason: "turn",
  });
  expect(genLog.latestRevision).toBe(2);
  genListState = advanceScopedPullRequestRefreshState(genListState, genLog, (event) =>
    pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(genListState.matchingRevision).toBe(2);

  // Quiet reconnect to the restarted stream replays rev 2 with the same streamId -> deduped.
  expect(
    appendPullRequestRefreshLog(genLog, {
      revision: 2,
      streamId: "stream-b",
      scope: { projectId: p2 },
      reason: "turn",
    }),
  ).toBe(genLog);

  // Next consecutive event on `stream-b` resumes scoped filtering (plain turn skips P1 list).
  genLog = appendPullRequestRefreshLog(genLog, {
    revision: 3,
    streamId: "stream-b",
    scope: { projectId: p2 },
    reason: "turn",
  });
  genListState = advanceScopedPullRequestRefreshState(genListState, genLog, (event) =>
    pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(genListState.matchingRevision).toBe(2);

  // Another restart that happens to land on the exact same revision/scope/reason is NOT deduped.
  genLog = appendPullRequestRefreshLog(genLog, {
    revision: 3,
    streamId: "stream-c",
    scope: { projectId: p2 },
    reason: "turn",
  });
  expect(genLog.latestRevision).toBe(4);
  genListState = advanceScopedPullRequestRefreshState(genListState, genLog, (event) =>
    pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(genListState.matchingRevision).toBe(4);

  // First observed signal past revision 1 may have missed earlier scopes: treat it as unscoped
  // once for already-mounted queries, dedupe quiet reconnect replays, and resume scoped filtering.
  let initialGapLog = EMPTY_PULL_REQUEST_REFRESH_LOG;
  let initialGapRefState = advanceScopedPullRequestRefreshState(undefined, initialGapLog, (event) =>
    pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  let initialGapListState = advanceScopedPullRequestRefreshState(
    undefined,
    initialGapLog,
    (event) => pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  initialGapLog = appendPullRequestRefreshLog(initialGapLog, {
    revision: 2,
    streamId: "stream-d",
    scope: { projectId: p2 },
    reason: "turn",
  });
  expect(initialGapLog.latestRevision).toBe(2);
  initialGapRefState = advanceScopedPullRequestRefreshState(
    initialGapRefState,
    initialGapLog,
    (event) => pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  initialGapListState = advanceScopedPullRequestRefreshState(
    initialGapListState,
    initialGapLog,
    (event) => pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(initialGapRefState.matchingRevision).toBe(2);
  expect(initialGapListState.matchingRevision).toBe(2);
  expect(
    appendPullRequestRefreshLog(initialGapLog, {
      revision: 2,
      streamId: "stream-d",
      scope: { projectId: p2 },
      reason: "turn",
    }),
  ).toBe(initialGapLog);

  initialGapLog = appendPullRequestRefreshLog(initialGapLog, {
    revision: 3,
    streamId: "stream-d",
    scope: { projectId: p2 },
    reason: "turn",
  });
  initialGapRefState = advanceScopedPullRequestRefreshState(
    initialGapRefState,
    initialGapLog,
    (event) => pullRequestRefreshMatchesRef(event, pr1, p1),
  );
  initialGapListState = advanceScopedPullRequestRefreshState(
    initialGapListState,
    initialGapLog,
    (event) => pullRequestRefreshMatchesList(event, { projectId: p1 }),
  );
  expect(initialGapRefState.matchingRevision).toBe(2);
  expect(initialGapListState.matchingRevision).toBe(2);
});

it("matches Azure DevOps URL, legacy, shorthand, and selector panels against canonical mutation notifications", () => {
  const orgA = ProjectId.make("org-a");
  const orgB = ProjectId.make("org-b");
  const orgBLegacy = ProjectId.make("org-b-legacy");

  const azureMutation = {
    revision: 2,
    scope: {
      projectId: orgB,
      projectIds: [orgB, orgBLegacy],
      repositories: [
        { host: "dev.azure.com", repository: "org-b/project/_git/web" },
        { host: "dev.azure.com", repository: "web" },
        { host: "org-b.visualstudio.com", repository: "web" },
      ],
      reference: {
        projectId: orgB,
        host: "dev.azure.com",
        repository: "org-b/project/_git/web",
        number: 7,
      },
    },
    reason: "mutation" as const,
  };

  // URL-based panels (same project, cross-project, legacy visualstudio.com) and selector panels all refresh.
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgB,
      host: "dev.azure.com",
      repository: "org-b/project/_git/web",
      number: 7,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgA,
      host: "dev.azure.com",
      repository: "org-b/project/_git/web",
      number: 7,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgA,
      host: "org-b.visualstudio.com",
      repository: "project/_git/web",
      number: 7,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgA,
      host: "org-b.visualstudio.com",
      repository: "DefaultCollection/project/_git/web",
      number: 7,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgB,
      host: "dev.azure.com",
      repository: "web",
      number: 7,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgB,
      repository: "web",
      number: 7,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgBLegacy,
      host: "org-b.visualstudio.com",
      repository: "web",
      number: 7,
    }),
  ).toBe(true);

  // Other PR numbers and other Azure organizations stay excluded.
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgB,
      host: "dev.azure.com",
      repository: "org-b/project/_git/web",
      number: 8,
    }),
  ).toBe(false);
  expect(
    pullRequestRefreshMatchesRef(azureMutation, {
      projectId: orgA,
      host: "dev.azure.com",
      repository: "org-a/project/_git/web",
      number: 7,
    }),
  ).toBe(false);

  // Stack and list views follow the same canonical Azure identity.
  expect(
    pullRequestRefreshMatchesStack(azureMutation, {
      projectId: orgA,
      host: "org-b.visualstudio.com",
      repository: "project/_git/web",
      number: 8,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesStack(azureMutation, {
      projectId: orgA,
      host: "dev.azure.com",
      repository: "org-a/project/_git/web",
      number: 8,
    }),
  ).toBe(false);
  expect(pullRequestRefreshMatchesList(azureMutation, { projectId: orgB })).toBe(true);
  expect(
    pullRequestRefreshMatchesList(azureMutation, {
      projectId: orgBLegacy,
      host: "org-b.visualstudio.com",
    }),
  ).toBe(true);
  expect(pullRequestRefreshMatchesList(azureMutation, { projectId: orgA })).toBe(false);

  // Shorthand dev.azure.com URL (`org/_git/web` when project equals repo) matches canonical `org/web/_git/web`.
  const shorthandMutation = {
    revision: 3,
    scope: {
      projectId: orgB,
      projectIds: [orgB],
      repositories: [
        { host: "dev.azure.com", repository: "org-b/web/_git/web" },
        { host: "dev.azure.com", repository: "web" },
      ],
      reference: {
        projectId: orgB,
        host: "dev.azure.com",
        repository: "org-b/web/_git/web",
        number: 11,
      },
    },
    reason: "checks-rerun" as const,
  };
  expect(
    pullRequestRefreshMatchesRef(shorthandMutation, {
      projectId: orgA,
      host: "dev.azure.com",
      repository: "org-b/_git/web",
      number: 11,
    }),
  ).toBe(true);

  // Cold/stale workspace index (no projectIds): deterministic org-b.visualstudio.com/web alias
  // refreshes legacy selector panels while keeping otherorg.visualstudio.com isolated.
  const otherOrgLegacy = ProjectId.make("other-org-legacy");
  const coldAzureMutation = {
    revision: 4,
    scope: {
      projectId: orgB,
      repositories: [
        { host: "dev.azure.com", repository: "org-b/project/_git/web" },
        { host: "dev.azure.com", repository: "web" },
        { host: "org-b.visualstudio.com", repository: "web" },
      ],
      reference: {
        projectId: orgB,
        host: "dev.azure.com",
        repository: "org-b/project/_git/web",
        number: 7,
      },
    },
    reason: "mutation" as const,
  };
  const orgBLegacyRef = {
    projectId: orgBLegacy,
    host: "org-b.visualstudio.com",
    repository: "web",
    number: 7,
  };
  const otherOrgLegacyRef = {
    projectId: otherOrgLegacy,
    host: "otherorg.visualstudio.com",
    repository: "web",
    number: 7,
  };
  expect(pullRequestRefreshMatchesRef(coldAzureMutation, orgBLegacyRef)).toBe(true);
  expect(pullRequestRefreshMatchesRef(coldAzureMutation, otherOrgLegacyRef)).toBe(false);
  expect(
    pullRequestRefreshMatchesRef(coldAzureMutation, {
      ...orgBLegacyRef,
      number: 8,
    }),
  ).toBe(false);
  expect(
    pullRequestRefreshMatchesStack(coldAzureMutation, {
      ...orgBLegacyRef,
      number: 8,
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesStack(coldAzureMutation, {
      ...otherOrgLegacyRef,
      number: 8,
    }),
  ).toBe(false);
  expect(
    pullRequestRefreshMatchesList(coldAzureMutation, {
      projectId: orgBLegacy,
      host: "org-b.visualstudio.com",
    }),
  ).toBe(true);
  expect(
    pullRequestRefreshMatchesList(coldAzureMutation, {
      projectId: otherOrgLegacy,
      host: "otherorg.visualstudio.com",
    }),
  ).toBe(false);
  expect(pullRequestRefreshMatchesListStats(coldAzureMutation, { refs: [orgBLegacyRef] })).toBe(
    true,
  );
  expect(pullRequestRefreshMatchesListStats(coldAzureMutation, { refs: [otherOrgLegacyRef] })).toBe(
    false,
  );
});

const SNAPSHOT_TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

function makeSnapshotSession(client: WsRpcProtocolClient): RpcSession {
  return {
    client: {
      ...client,
      [WS_METHODS.pullRequestsInvalidate]:
        client[WS_METHODS.pullRequestsInvalidate] ?? (() => Effect.void),
    },
    initialConfig: client[WS_METHODS.serverGetConfig]?.({}).pipe(Effect.orDie) ?? Effect.never,
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
}

const makeSnapshotTestRuntime = Effect.fn("makeSnapshotTestRuntime")(function* (
  client: WsRpcProtocolClient,
) {
  const connectionState: SupervisorConnectionState = {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
  };
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: SNAPSHOT_TARGET,
    state: yield* SubscriptionRef.make(connectionState),
    session: yield* SubscriptionRef.make(Option.some(makeSnapshotSession(client))),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    entries: yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
      new Map([
        [
          SNAPSHOT_TARGET.environmentId,
          { target: SNAPSHOT_TARGET, profile: Option.none(), enabled: true },
        ],
      ]),
    ),
    run: (_environmentId, effect) =>
      Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    runStream: (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    followStream: (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
  } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
      Layer.succeed(PullRequestDiffLoader.PullRequestDiffLoader, {
        load: () => Effect.die("unused"),
      }),
      Layer.succeed(EnvironmentQueryStore, null),
      PullRequestRefreshes.layer.pipe(
        Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry)),
      ),
    ),
  );
  const atoms = createPullRequestEnvironmentAtoms(runtime, {});
  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (reg) =>
    Effect.sync(() => reg.dispose()),
  );
  return { atoms, registry };
});

it.effect("caches snapshot file reads by host and revision and refreshes them explicitly", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const reads: PullRequestDiffFileContentsInput[] = [];
      const client = {
        [WS_METHODS.pullRequestsDiffFileContents]: (input: PullRequestDiffFileContentsInput) =>
          Effect.sync(() => {
            reads.push(input);
            return { oldContents: "", newContents: `${input.host}:${input.commit}` };
          }),
      } as unknown as WsRpcProtocolClient;
      const { atoms, registry } = yield* makeSnapshotTestRuntime(client);
      const input = {
        projectId: ProjectId.make("project-1"),
        host: "github.com",
        repository: "acme/web",
        number: 1,
        commit: "reviewed-head",
        changeType: "new",
        oldPath: ".editorconfig",
        newPath: ".editorconfig",
      } as const;
      const query = atoms.diffFileContentsQuery({
        environmentId: SNAPSHOT_TARGET.environmentId,
        input,
      });
      yield* AtomRegistry.mount(registry, query);
      expect((yield* AtomRegistry.getResult(registry, query)).newContents).toBe(
        "github.com:reviewed-head",
      );
      const same = atoms.diffFileContentsQuery({
        environmentId: SNAPSHOT_TARGET.environmentId,
        input: { ...input },
      });
      yield* AtomRegistry.mount(registry, same);
      expect((yield* AtomRegistry.getResult(registry, same)).newContents).toBe(
        "github.com:reviewed-head",
      );
      expect(reads).toHaveLength(1);
      for (const scoped of [
        { ...input, commit: "historical" },
        { ...input, host: "github.example.com" },
      ]) {
        const other = atoms.diffFileContentsQuery({
          environmentId: SNAPSHOT_TARGET.environmentId,
          input: scoped,
        });
        yield* AtomRegistry.mount(registry, other);
        expect((yield* AtomRegistry.getResult(registry, other)).newContents).toBe(
          `${scoped.host}:${scoped.commit}`,
        );
      }
      expect(reads).toHaveLength(3);
      registry.refresh(query);
      expect(
        (yield* AtomRegistry.getResult(registry, query, { suspendOnWaiting: true })).newContents,
      ).toBe("github.com:reviewed-head");
      expect(reads).toHaveLength(4);
    }),
  ),
);
