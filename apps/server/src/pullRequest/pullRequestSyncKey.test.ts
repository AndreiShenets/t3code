import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it } from "vite-plus/test";

import { pullRequestSyncKey } from "./pullRequestSyncKey.ts";

describe("pullRequestSyncKey", () => {
  it("expands custom Azure repository names without dropping collection paths or ports", () => {
    const identity = {
      provider: SourceControlProviderKind.make("azure-devops-custom-server"),
      name: "Web",
      canonicalKey: "code.example:8080/tfs/default%20collection/project/_git/web",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "http://code.example:8080/tfs/Default%20Collection/Project/_git/Web",
      },
    };
    const reference = { projectId: ProjectId.make("project"), repository: "Web", number: 7 };
    const expected = {
      host: "code.example:8080",
      repository: "tfs/default%20collection/project/_git/web",
      number: 7,
    };
    expect(pullRequestSyncKey(reference, identity)).toEqual(expected);
    expect(pullRequestSyncKey({ ...reference, host: "code.example:8080" }, identity)).toEqual(
      expected,
    );
    expect(pullRequestSyncKey({ ...reference, host: "code.example:8081" }, identity)).toBeNull();
    expect(pullRequestSyncKey({ ...reference, repository: "other" }, identity)).toBeNull();
  });
  const reference = { projectId: ProjectId.make("project"), repository: "web", number: 7 };
  it("normalizes complete hosted aliases without requiring a checkout", () => {
    expect(
      pullRequestSyncKey({
        ...reference,
        host: "org.visualstudio.com",
        repository: "project/_git/web",
      }),
    ).toEqual({ host: "dev.azure.com", repository: "org/project/_git/web", number: 7 });
    expect(
      pullRequestSyncKey({ ...reference, host: "github.com", repository: "acme/web" }),
    ).toEqual({ host: "github.com", repository: "acme/web", number: 7 });
    expect(pullRequestSyncKey(reference)).toBeNull();
  });

  it("resolves bare Azure DevOps repositories across cloud host aliases within the same org", () => {
    const identity = (canonicalKey: string): RepositoryIdentity => ({
      canonicalKey,
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: `https://${canonicalKey}` },
      displayName: canonicalKey,
      provider: SourceControlProviderKind.make("azure-devops"),
      owner: "acme",
      name: "web",
    });
    const legacy = identity("acme.visualstudio.com/proj/_git/web");
    const modern = identity("dev.azure.com/acme/proj/_git/web");
    const expected = { host: "dev.azure.com", repository: "acme/proj/_git/web", number: 7 };

    expect(pullRequestSyncKey({ ...reference, host: "dev.azure.com" }, legacy)).toEqual(expected);
    expect(pullRequestSyncKey({ ...reference, host: "acme.visualstudio.com" }, modern)).toEqual(
      expected,
    );
    expect(
      pullRequestSyncKey({ ...reference, host: "otherorg.visualstudio.com" }, modern),
    ).toBeNull();
  });
});
