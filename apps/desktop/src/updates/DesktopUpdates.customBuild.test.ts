// oxlint-disable-next-line effecttsgo/node-builtin-import -- Test fixture hashes synthetic installer bytes.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, it } from "@effect/vitest";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import {
  CUSTOM_BUILD_REPOSITORY,
  UPSTREAM_RELEASE_REPOSITORY,
  formatCustomBuildVersion,
} from "./customBuildRelease.ts";
import { wrapElectronUpdaterForCustomBuilds } from "./customBuildUpdater.ts";
import { flushCallbacks, makeHarness } from "./updatesTestHarness.ts";

const INSTALLER_BYTES = new TextEncoder().encode("fake-nsis-installer-payload");
const INSTALLER_SHA256 = NodeCrypto.createHash("sha256").update(INSTALLER_BYTES).digest("hex");

function makeCustomRelease(input: {
  readonly version: string;
  readonly stamp: string;
  readonly publishedAt: string;
  readonly upstreamNightly?: string;
}) {
  const tag = `as-custom-v${input.version}-${input.stamp}`;
  const installerName = `AS-Code-${input.version}-${input.stamp}-x64.exe`;
  const prefix = `https://github.com/${CUSTOM_BUILD_REPOSITORY}/releases/download/${tag}/`;
  return {
    tag_name: tag,
    draft: false,
    published_at: input.publishedAt,
    body: input.upstreamNightly
      ? `## Source\n\n- Upstream nightly: [v${input.upstreamNightly}](https://github.com/${UPSTREAM_RELEASE_REPOSITORY}/releases/tag/v${input.upstreamNightly}); base version **${input.version}**.\n`
      : "## Source\n",
    assets: [
      {
        name: installerName,
        size: INSTALLER_BYTES.byteLength,
        browser_download_url: `${prefix}${installerName}`,
      },
      {
        name: "SHA256SUMS",
        size: 128,
        browser_download_url: `${prefix}SHA256SUMS`,
      },
    ],
  };
}

function makeUpstreamNightly(version: string, publishedAt: string, highlight: string) {
  return {
    tag_name: `v${version}`,
    draft: false,
    published_at: publishedAt,
    body: [
      `v${version} · 12 changes from 4 contributors`,
      "",
      `- **${highlight}.** Details for ${version}.`,
      "",
      "### Plus 11 more bug fixes and performance improvements.",
      "",
      "<details><summary>Full changelog</summary>",
      "- raw commit",
      "</details>",
    ].join("\n"),
  };
}

function makeMockHttpClient(routes: Readonly<Record<string, () => Response>>) {
  return HttpClient.make((request) =>
    Effect.sync(() => {
      const handler = routes[request.url];
      if (!handler) {
        return HttpClientResponse.fromWeb(request, new Response("Not Found", { status: 404 }));
      }
      return HttpClientResponse.fromWeb(request, handler());
    }),
  );
}

describe("DesktopUpdates custom builds", () => {
  it.effect(
    "checks custom builds, collects multiple upstream release notes with cap, and auto-predownloads the custom installer",
    () => {
      const targetStamp = "202612160905";
      const targetInstallerName = `AS-Code-0.1.17-${targetStamp}-x64.exe`;
      const targetTag = `as-custom-v0.1.17-${targetStamp}`;
      const downloadPrefix = `https://github.com/${CUSTOM_BUILD_REPOSITORY}/releases/download/${targetTag}/`;

      const upstreamReleases = [
        // Newer than the target custom build's upstream nightly -> must be excluded.
        makeUpstreamNightly("0.1.17-nightly.20261216.6316", "2026-12-16T10:30:00Z", "Too new"),
        // 7 nightlies included between installed build (Dec 10) and target custom build (6303).
        makeUpstreamNightly("0.1.17-nightly.20261216.6303", "2026-12-16T07:50:00Z", "Feature 7"),
        makeUpstreamNightly("0.1.17-nightly.20261215.6290", "2026-12-15T18:00:00Z", "Feature 6"),
        makeUpstreamNightly("0.1.17-nightly.20261215.6280", "2026-12-15T09:00:00Z", "Feature 5"),
        makeUpstreamNightly("0.1.17-nightly.20261214.6270", "2026-12-14T14:00:00Z", "Feature 4"),
        makeUpstreamNightly("0.1.17-nightly.20261213.6260", "2026-12-13T14:00:00Z", "Feature 3"),
        makeUpstreamNightly("0.1.17-nightly.20261212.6250", "2026-12-12T14:00:00Z", "Feature 2"),
        makeUpstreamNightly("0.1.17-nightly.20261211.6240", "2026-12-11T14:00:00Z", "Feature 1"),
        // Older than installed build -> must be excluded.
        makeUpstreamNightly("0.1.17-nightly.20261210.6200", "2026-12-10T07:00:00Z", "Already in"),
      ];

      const httpClient = makeMockHttpClient({
        [`https://api.github.com/repos/${CUSTOM_BUILD_REPOSITORY}/releases?per_page=100&page=1`]:
          () =>
            Response.json([
              makeCustomRelease({
                version: "0.1.17",
                stamp: targetStamp,
                publishedAt: "2026-12-16T09:26:31Z",
                upstreamNightly: "0.1.17-nightly.20261216.6303",
              }),
            ]),
        [`https://api.github.com/repos/${UPSTREAM_RELEASE_REPOSITORY}/releases?per_page=100&page=1`]:
          () => Response.json(upstreamReleases),
        [`${downloadPrefix}SHA256SUMS`]: () =>
          new Response(`${INSTALLER_SHA256}  ${targetInstallerName}\n`, { status: 200 }),
        [`${downloadPrefix}${targetInstallerName}`]: () =>
          new Response(INSTALLER_BYTES, { status: 200 }),
      });

      const harness = makeHarness({
        platform: "win32",
        appVersion: "0.1.17",
        customBuildStamp: "202612100900",
        customBuildTimestamp: "2026-12-10T09:00:00Z",
        env: { T3CODE_DESKTOP_MOCK_UPDATES: "false" },
        httpClient,
        useRealFileSystem: true,
      });

      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          const { changes } = yield* updates.subscribe;
          yield* updates.configure;

          // Advance past the 15s startup poll delay: triggers check + automatic background predownload.
          const waitDownloaded = yield* changes.pipe(
            Stream.filter((state) => state.status === "downloaded"),
            Stream.runHead,
            Effect.forkChild,
          );
          yield* TestClock.adjust("15 seconds");
          const downloadedState = yield* Fiber.join(waitDownloaded);
          expect(Option.isSome(downloadedState)).toBe(true);

          const state = yield* updates.getState;
          expect(state.channel).toBe("nightly");
          expect(state.currentVersion).toBe(formatCustomBuildVersion("0.1.17", "202612100900"));
          expect(state.status).toBe("downloaded");
          expect(state.availableVersion).toBe(formatCustomBuildVersion("0.1.17", targetStamp));
          expect(state.downloadedVersion).toBe(formatCustomBuildVersion("0.1.17", targetStamp));
          expect(state.releaseNotes.map((note) => note.version)).toEqual([
            "0.1.17-nightly.20261216.6303",
            "0.1.17-nightly.20261215.6290",
            "0.1.17-nightly.20261215.6280",
            "0.1.17-nightly.20261214.6270",
            "0.1.17-nightly.20261213.6260",
            "0.1.17-nightly.20261212.6250",
          ]);
          expect(state.releaseNotes[0]?.releasedAt).toBe("2026-12-16T07:50:00Z");
          expect(state.omittedReleaseCount).toBe(1);
          expect(harness.checkCount()).toBe(0);
          expect(harness.downloadCount()).toBe(0);
        }),
      ).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("reports up-to-date when no newer custom build exists", () => {
    const httpClient = makeMockHttpClient({
      [`https://api.github.com/repos/${CUSTOM_BUILD_REPOSITORY}/releases?per_page=100&page=1`]:
        () =>
          Response.json([
            makeCustomRelease({
              version: "0.1.17",
              stamp: "202612160905",
              publishedAt: "2026-12-16T09:26:31Z",
            }),
          ]),
    });

    const harness = makeHarness({
      platform: "win32",
      appVersion: "0.1.17",
      customBuildStamp: "202612160905",
      customBuildTimestamp: "2026-12-16T09:05:00Z",
      env: { T3CODE_DESKTOP_MOCK_UPDATES: "false" },
      httpClient,
      useRealFileSystem: true,
    });

    return Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;

      const result = yield* updates.check("manual");
      yield* flushCallbacks;

      expect(result.checked).toBe(true);
      const state = yield* updates.getState;
      expect(state.status).toBe("up-to-date");
      expect(state.availableVersion).toBeNull();
      expect(state.releaseNotes).toEqual([]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "attaches newer upstream release notes to up-to-date state when no newer custom build exists",
    () => {
      const httpClient = makeMockHttpClient({
        [`https://api.github.com/repos/${CUSTOM_BUILD_REPOSITORY}/releases?per_page=100&page=1`]:
          () =>
            Response.json([
              makeCustomRelease({
                version: "0.1.17",
                stamp: "202612160905",
                publishedAt: "2026-12-16T09:26:31Z",
                upstreamNightly: "0.1.17-nightly.20261216.6303",
              }),
            ]),
        [`https://api.github.com/repos/${UPSTREAM_RELEASE_REPOSITORY}/releases?per_page=100&page=1`]:
          () =>
            Response.json([
              makeUpstreamNightly(
                "0.1.17-nightly.20261216.6316",
                "2026-12-16T11:30:00Z",
                "Newer 2",
              ),
              makeUpstreamNightly(
                "0.1.17-nightly.20261216.6310",
                "2026-12-16T10:00:00Z",
                "Newer 1",
              ),
              makeUpstreamNightly(
                "0.1.17-nightly.20261216.6303",
                "2026-12-16T07:50:00Z",
                "Already in",
              ),
            ]),
      });

      const harness = makeHarness({
        platform: "win32",
        appVersion: "0.1.17",
        customBuildStamp: "202612160905",
        customBuildTimestamp: "2026-12-16T09:05:00Z",
        env: { T3CODE_DESKTOP_MOCK_UPDATES: "false" },
        httpClient,
        useRealFileSystem: true,
      });

      return Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        yield* updates.check("manual");
        yield* flushCallbacks;

        const state = yield* updates.getState;
        expect(state.status).toBe("up-to-date");
        expect(state.availableVersion).toBeNull();
        expect(state.downloadedVersion).toBeNull();
        expect(state.releaseNotes.map((note) => note.version)).toEqual([
          "0.1.17-nightly.20261216.6316",
          "0.1.17-nightly.20261216.6310",
        ]);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("still offers the custom build when fetching upstream release notes fails", () => {
    const targetStamp = "202612160905";
    const httpClient = makeMockHttpClient({
      [`https://api.github.com/repos/${CUSTOM_BUILD_REPOSITORY}/releases?per_page=100&page=1`]:
        () =>
          Response.json([
            makeCustomRelease({
              version: "0.1.17",
              stamp: targetStamp,
              publishedAt: "2026-12-16T09:26:31Z",
              upstreamNightly: "0.1.17-nightly.20261216.6303",
            }),
          ]),
      [`https://api.github.com/repos/${UPSTREAM_RELEASE_REPOSITORY}/releases?per_page=100&page=1`]:
        () => new Response("Rate limited", { status: 403 }),
    });

    const harness = makeHarness({
      platform: "win32",
      appVersion: "0.1.17",
      customBuildStamp: "202612150849",
      customBuildTimestamp: "2026-12-15T08:49:00Z",
      env: { T3CODE_DESKTOP_MOCK_UPDATES: "false" },
      httpClient,
      useRealFileSystem: true,
    });

    return Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;

      yield* updates.check("manual");
      yield* flushCallbacks;

      const state = yield* updates.getState;
      expect(state.status).toBe("available");
      expect(state.availableVersion).toBe(formatCustomBuildVersion("0.1.17", targetStamp));
      expect(state.releaseNotes).toEqual([]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("rejects a custom download whose SHA256 does not match SHA256SUMS", () => {
    const targetStamp = "202612160905";
    const targetInstallerName = `AS-Code-0.1.17-${targetStamp}-x64.exe`;
    const downloadPrefix = `https://github.com/${CUSTOM_BUILD_REPOSITORY}/releases/download/as-custom-v0.1.17-${targetStamp}/`;

    const httpClient = makeMockHttpClient({
      [`https://api.github.com/repos/${CUSTOM_BUILD_REPOSITORY}/releases?per_page=100&page=1`]:
        () =>
          Response.json([
            makeCustomRelease({
              version: "0.1.17",
              stamp: targetStamp,
              publishedAt: "2026-12-16T09:26:31Z",
            }),
          ]),
      [`https://api.github.com/repos/${UPSTREAM_RELEASE_REPOSITORY}/releases?per_page=100&page=1`]:
        () => Response.json([]),
      [`${downloadPrefix}SHA256SUMS`]: () =>
        new Response(`${"0".repeat(64)}  ${targetInstallerName}\n`, { status: 200 }),
      [`${downloadPrefix}${targetInstallerName}`]: () =>
        new Response(INSTALLER_BYTES, { status: 200 }),
    });

    const harness = makeHarness({
      platform: "win32",
      appVersion: "0.1.17",
      customBuildStamp: "202612150849",
      customBuildTimestamp: "2026-12-15T08:49:00Z",
      env: { T3CODE_DESKTOP_MOCK_UPDATES: "false" },
      httpClient,
      useRealFileSystem: true,
    });

    return Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;

      yield* updates.check("manual");
      yield* flushCallbacks;
      const result = yield* updates.download;

      expect(result.accepted).toBe(true);
      expect(result.completed).toBe(false);
      expect(result.state.status).toBe("available");
      expect(result.state.errorContext).toBe("download");
      expect(result.state.downloadedVersion).toBeNull();
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("delegates to upstream electron-updater when switched to the Stable track", () => {
    const harness = makeHarness({
      platform: "win32",
      appVersion: "0.1.17",
      customBuildStamp: "202612150849",
      customBuildTimestamp: "2026-12-15T08:49:00Z",
      env: { T3CODE_DESKTOP_MOCK_UPDATES: "false" },
      savedChannel: "nightly",
      useRealFileSystem: true,
    });

    return Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;

      yield* updates.setChannel("latest", { minimumVersion: "0.1.17" });
      yield* flushCallbacks;

      expect(harness.checkCount()).toBe(1);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "launches the verified NSIS installer silently with force-run and quits the app",
    () => {
      const targetStamp = "202612160905";
      const targetInstallerName = `AS-Code-0.1.17-${targetStamp}-x64.exe`;
      const downloadPrefix = `https://github.com/${CUSTOM_BUILD_REPOSITORY}/releases/download/as-custom-v0.1.17-${targetStamp}/`;
      const launches: Array<{ readonly path: string; readonly args: ReadonlyArray<string> }> = [];
      let quitCount = 0;

      const httpClient = makeMockHttpClient({
        [`https://api.github.com/repos/${CUSTOM_BUILD_REPOSITORY}/releases?per_page=100&page=1`]:
          () =>
            Response.json([
              makeCustomRelease({
                version: "0.1.17",
                stamp: targetStamp,
                publishedAt: "2026-12-16T09:26:31Z",
              }),
            ]),
        [`https://api.github.com/repos/${UPSTREAM_RELEASE_REPOSITORY}/releases?per_page=100&page=1`]:
          () => Response.json([]),
        [`${downloadPrefix}SHA256SUMS`]: () =>
          new Response(`${INSTALLER_SHA256}  ${targetInstallerName}\n`, { status: 200 }),
        [`${downloadPrefix}${targetInstallerName}`]: () =>
          new Response(INSTALLER_BYTES, { status: 200 }),
      });

      const layerEnv = DesktopEnvironment.layer({
        dirname: "/repo/apps/desktop/src",
        homeDirectory: `/tmp/t3-custom-updater-test-${process.pid}`,
        platform: "win32",
        processArch: "x64",
        appVersion: "0.1.17",
        appPath: "/repo",
        isPackaged: true,
        resourcesPath: "/missing/resources",
        runningUnderArm64Translation: false,
        customBuildStamp: "202612150849",
        customBuildTimestamp: "2026-12-15T08:49:00Z",
      }).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({}))));

      return Effect.scoped(
        Effect.gen(function* () {
          const environment = yield* DesktopEnvironment.DesktopEnvironment;
          const fileSystem = yield* FileSystem.FileSystem;
          let downloadedPath: string | undefined;

          const baseUpdater = {
            setFeedURL: () => Effect.void,
            setAutoDownload: () => Effect.void,
            setAutoInstallOnAppQuit: () => Effect.void,
            setChannel: () => Effect.void,
            setAllowPrerelease: () => Effect.void,
            allowDowngrade: Effect.succeed(false),
            setAllowDowngrade: () => Effect.void,
            setFullChangelog: () => Effect.void,
            setDisableDifferentialDownload: () => Effect.void,
            checkForUpdates: () => Effect.die("unexpected upstream check"),
            downloadUpdate: Effect.die("unexpected upstream download"),
            prepareInstall: Effect.void,
            quitAndInstall: () => Effect.die("unexpected upstream quitAndInstall"),
            on: () => Effect.void,
          } satisfies ElectronUpdater.ElectronUpdater["Service"];

          const electronApp = {
            quit: Effect.sync(() => {
              quitCount += 1;
            }),
          } as unknown as ElectronApp.ElectronApp["Service"];

          const updater = wrapElectronUpdaterForCustomBuilds({
            baseUpdater,
            environment,
            fileSystem,
            httpClient,
            electronApp,
            enabled: true,
            launchInstaller: (path, args) =>
              Effect.sync(() => {
                launches.push({ path, args });
              }),
          });

          yield* updater.on("update-downloaded", (info: unknown) => {
            downloadedPath = (info as { readonly downloadedFile?: string }).downloadedFile;
          });

          yield* updater.checkForUpdates(false);
          yield* updater.downloadUpdate;
          expect(downloadedPath).toBeDefined();

          yield* updater.quitAndInstall({ isSilent: true, isForceRunAfter: true });
          expect(launches).toEqual([
            {
              path: downloadedPath!,
              args: ["--updated", "/S", "--force-run"],
            },
          ]);
          expect(quitCount).toBe(1);

          // Tampering with the downloaded file before a second install must fail without launching.
          yield* fileSystem.writeFileString(downloadedPath!, "tampered");
          const tamperedExit = yield* Effect.exit(
            updater.quitAndInstall({ isSilent: true, isForceRunAfter: true }),
          );
          expect(tamperedExit._tag).toBe("Failure");
          expect(launches).toHaveLength(1);
          expect(quitCount).toBe(1);
        }),
      ).pipe(Effect.provide(Layer.mergeAll(layerEnv, NodeServices.layer)));
    },
  );
});
