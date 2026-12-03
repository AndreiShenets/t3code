import { describe, expect, it } from "vite-plus/test";

import { getPullRequestActorName, isSshRemoteUrl, userlessScpRemoteHost } from "./sourceControl.ts";

describe("getPullRequestActorName", () => {
  it("shows a known name instead of an opaque account ID", () => {
    expect(
      getPullRequestActorName({
        login: "64d61648-5e0b-4335-bcec-3a3d88963c89",
        name: "Andrei Shenets",
      }),
    ).toBe("Andrei Shenets");
  });

  it("falls back to the login when the name is missing or blank", () => {
    for (const name of [null, "", "   "]) {
      expect(getPullRequestActorName({ login: "octocat", name })).toBe("octocat");
    }
  });

  it("trims display names and preserves readable handles", () => {
    expect(getPullRequestActorName({ login: "octocat", name: "  Mona Lisa  " })).toBe("Mona Lisa");
    expect(getPullRequestActorName({ login: "octocat", name: "octocat" })).toBe("octocat");
  });

  it("preserves the caller's missing-author label", () => {
    expect(getPullRequestActorName(null)).toBe("ghost");
    expect(getPullRequestActorName(undefined, "Unknown author")).toBe("Unknown author");
  });
});

describe("isSshRemoteUrl", () => {
  it.each([
    "git@github.com:owner/repo.git",
    "alice+ci@github.com:owner/repo.git",
    "ssh://git@github.com/owner/repo.git",
    "github.com:owner/repo.git",
    "github-work:owner/repo.git",
    "gitserver:repo.git",
    "ssh.dev.azure.com:v3/Org/My Project/My Repo",
    "buildbox:/srv//git/repo.git",
    "buildbox:/srv/git/repo.git//",
  ])("reads %s as SSH", (remoteUrl) => {
    expect(isSshRemoteUrl(remoteUrl)).toBe(true);
  });

  it.each([
    "https://github.com/owner/repo.git",
    "C:/repos/repo",
    "/srv/git/repo.git",
    "./team:group/repo",
    "file:///srv/git/repo.git",
    "hg::owner/repo",
    "C:repo.git",
    "ssh.dev.azure.com :v3/Org/MyProject/MyRepo",
    "-oProxyCommand=x@github.com:owner/repo.git",
    "-oProxyCommand=x:owner/repo.git",
    "@github.com:owner/repo.git",
    ".\\dir@github.com:owner/repo",
  ])("does not read %s as SSH", (remoteUrl) => {
    expect(isSshRemoteUrl(remoteUrl)).toBe(false);
    expect(userlessScpRemoteHost(remoteUrl)).toBeNull();
  });
});
