// oxlint-disable effecttsgo/node-builtin-import -- Incremental hashing and detached NSIS launch match electron-updater.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { compareSemverVersions } from "@t3tools/shared/semver";
import type * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import type * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import {
  CUSTOM_BUILD_REPOSITORY,
  CustomBuildReleases,
  type SelectedCustomBuild,
  UPSTREAM_RELEASE_REPOSITORY,
  UpstreamReleases,
  customBuildChecksum,
  selectCustomBuild,
  selectCustomBuildByStamp,
  selectUpstreamReleaseNotes,
} from "./customBuildRelease.ts";

const USER_AGENT = "T3-Code-AS-Custom";
const MAX_CUSTOM_RELEASE_PAGES = 5;
const MAX_UPSTREAM_RELEASE_PAGES = 3;

class CustomBuildUpdaterError extends Schema.TaggedError<CustomBuildUpdaterError>()(
  "CustomBuildUpdaterError",
  {
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export type CustomBuildInstallerLauncher = (
  installerPath: string,
  args: ReadonlyArray<string>,
) => Effect.Effect<void, CustomBuildUpdaterError>;

const defaultLaunchInstaller: CustomBuildInstallerLauncher = (installerPath, args) =>
  Effect.callback<void, CustomBuildUpdaterError>((resume) => {
    try {
      const child = NodeChildProcess.spawn(installerPath, [...args], {
        detached: true,
        stdio: "ignore",
      });
      child.once("error", (cause) => {
        resume(
          Effect.fail(
            new CustomBuildUpdaterError({
              detail: "Could not launch custom build installer.",
              cause,
            }),
          ),
        );
      });
      child.once("spawn", () => {
        child.unref();
        resume(Effect.void);
      });
    } catch (cause) {
      resume(
        Effect.fail(
          new CustomBuildUpdaterError({
            detail: "Could not launch custom build installer.",
            cause,
          }),
        ),
      );
    }
  });

export function isCustomBuildHost(
  environment: Pick<
    DesktopEnvironment.DesktopEnvironment["Service"],
    "customBuildStamp" | "platform" | "processArch" | "isPackaged"
  >,
): boolean {
  return (
    Boolean(environment.customBuildStamp) &&
    environment.platform === "win32" &&
    environment.processArch === "x64" &&
    environment.isPackaged
  );
}

interface DownloadedCustomBuild {
  readonly directory: string;
  readonly path: string;
  readonly sha256: string;
  readonly version: string;
  readonly downloadUrl: string;
  readonly size: number;
}

export function wrapElectronUpdaterForCustomBuilds(input: {
  readonly baseUpdater: ElectronUpdater.ElectronUpdater["Service"];
  readonly environment: DesktopEnvironment.DesktopEnvironment["Service"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly httpClient: HttpClient.HttpClient;
  readonly electronApp: ElectronApp.ElectronApp["Service"];
  readonly enabled: boolean;
  readonly launchInstaller?: CustomBuildInstallerLauncher;
}): ElectronUpdater.ElectronUpdater["Service"] {
  if (!input.enabled || !isCustomBuildHost(input.environment)) {
    return input.baseUpdater;
  }

  const currentStamp = input.environment.customBuildStamp!;
  const client = HttpClient.followRedirects(input.httpClient);
  const launchInstaller = input.launchInstaller ?? defaultLaunchInstaller;
  const listeners = new Map<string, Set<(...args: ReadonlyArray<unknown>) => void>>();

  let currentChannel: string = input.environment.defaultDesktopSettings.updateChannel;
  let selectedRelease: SelectedCustomBuild | null = null;
  let downloaded: DownloadedCustomBuild | null = null;

  const usingCustomBuild = () => currentChannel === "nightly";

  const emit = (eventName: string, ...args: ReadonlyArray<unknown>) => {
    const eventListeners = listeners.get(eventName);
    if (!eventListeners) return;
    for (const listener of eventListeners) {
      listener(...args);
    }
  };

  const request = (url: string) =>
    client
      .get(url, { headers: { "User-Agent": USER_AGENT } })
      .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));

  const hashFile = (path: string) =>
    input.fileSystem.stream(path).pipe(
      Stream.runFold(
        () => NodeCrypto.createHash("sha256"),
        (hash, chunk) => hash.update(chunk),
      ),
      Effect.map((hash) => hash.digest("hex")),
    );

  const fetchCustomReleases = Effect.gen(function* () {
    const all: Array<(typeof CustomBuildReleases.Type)[number]> = [];
    for (let page = 1; page <= MAX_CUSTOM_RELEASE_PAGES; page++) {
      const response = yield* request(
        `https://api.github.com/repos/${CUSTOM_BUILD_REPOSITORY}/releases?per_page=100&page=${page}`,
      );
      const batch = yield* response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(CustomBuildReleases)),
      );
      all.push(...batch);
      if (batch.length < 100 || selectCustomBuild(all) !== null) break;
    }
    return {
      selected: selectCustomBuild(all),
      installed: selectCustomBuildByStamp(all, currentStamp),
    };
  }).pipe(Effect.timeout("30 seconds"));

  const fetchUpstreamReleaseNotes = Effect.fn("desktop.customBuildUpdater.fetchUpstreamNotes")(
    function* (selected: SelectedCustomBuild | undefined, installedBody: string | undefined) {
      const currentTime = input.environment.customBuildTimestamp
        ? Date.parse(input.environment.customBuildTimestamp)
        : Number.NaN;
      const all: Array<(typeof UpstreamReleases.Type)[number]> = [];
      for (let page = 1; page <= MAX_UPSTREAM_RELEASE_PAGES; page++) {
        const response = yield* request(
          `https://api.github.com/repos/${UPSTREAM_RELEASE_REPOSITORY}/releases?per_page=100&page=${page}`,
        );
        const batch = yield* response.json.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(UpstreamReleases)),
        );
        all.push(...batch);
        if (batch.length < 100) break;
        const oldestPublished = batch[batch.length - 1]?.published_at;
        if (
          Number.isFinite(currentTime) &&
          oldestPublished &&
          Date.parse(oldestPublished) <= currentTime
        ) {
          break;
        }
      }
      return selectUpstreamReleaseNotes(all, {
        currentTimestamp: input.environment.customBuildTimestamp,
        currentBody: installedBody,
        targetBody: selected?.body,
        targetPublishedAt: selected?.publishedAt,
      });
    },
    Effect.timeout("15 seconds"),
    Effect.orElseSucceed(() => []),
  );

  const checkCustomBuild = Effect.gen(function* () {
    emit("checking-for-update");
    const { selected, installed } = yield* fetchCustomReleases;
    if (!selected || selected.stamp <= currentStamp) {
      if (!downloaded) selectedRelease = null;
      const releaseNotes = yield* fetchUpstreamReleaseNotes(undefined, installed?.body);
      emit("update-not-available", releaseNotes.length > 0 ? { releaseNotes } : undefined);
      return;
    }

    // Never evict or downgrade an already-verified download when the feed rolls back.
    if (
      downloaded !== null &&
      compareSemverVersions(selected.customVersion, downloaded.version) < 0
    ) {
      emit("update-available", {
        version: selected.customVersion,
        releaseDate: selected.publishedAt,
      });
      return;
    }

    const retainedMatches =
      downloaded !== null &&
      downloaded.downloadUrl === selected.installer.browser_download_url &&
      downloaded.size === selected.installer.size &&
      (yield* input.fileSystem.exists(downloaded.path).pipe(Effect.orElseSucceed(() => false)));

    selectedRelease = selected;
    if (retainedMatches) {
      emit("update-available", {
        version: selected.customVersion,
        releaseDate: selected.publishedAt,
      });
      return;
    }

    const releaseNotes = yield* fetchUpstreamReleaseNotes(selected, installed?.body);
    emit("update-available", {
      version: selected.customVersion,
      releaseNotes,
      releaseDate: selected.publishedAt,
    });
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
          channel: currentChannel,
          cause,
        }),
    ),
  );

  const downloadCustomBuild = Effect.gen(function* () {
    const selected = selectedRelease;
    if (!selected) {
      return yield* new CustomBuildUpdaterError({
        detail: "No custom build update is selected to download.",
      });
    }

    const checksumResponse = yield* request(selected.checksums.browser_download_url).pipe(
      Effect.timeout("30 seconds"),
    );
    const checksumText = yield* checksumResponse.text.pipe(Effect.timeout("30 seconds"));
    const expectedHash = customBuildChecksum(checksumText, selected.installer.name);
    if (!expectedHash) {
      return yield* new CustomBuildUpdaterError({
        detail: `Missing SHA256 checksum for ${selected.installer.name}.`,
      });
    }

    const directory = yield* input.fileSystem.makeTempDirectory({ prefix: "t3-custom-update-" });
    const target = input.environment.path.join(directory, selected.installer.name);
    const hasher = NodeCrypto.createHash("sha256");
    let receivedBytes = 0;

    yield* Effect.gen(function* () {
      const response = yield* request(selected.installer.browser_download_url);
      yield* response.stream.pipe(
        Stream.mapEffect((chunk) =>
          Effect.gen(function* () {
            receivedBytes += chunk.byteLength;
            if (receivedBytes > selected.installer.size) {
              return yield* new CustomBuildUpdaterError({
                detail: `Download exceeded expected size for ${selected.installer.name}.`,
              });
            }
            hasher.update(chunk);
            const percent =
              selected.installer.size > 0
                ? Math.min(100, (receivedBytes / selected.installer.size) * 100)
                : 0;
            emit("download-progress", { percent });
            return chunk;
          }),
        ),
        Stream.run(input.fileSystem.sink(target)),
      );

      const actualHash = hasher.digest("hex");
      const info = yield* input.fileSystem.stat(target);
      if (actualHash !== expectedHash || Number(info.size) !== selected.installer.size) {
        return yield* new CustomBuildUpdaterError({
          detail: `Checksum verification failed for ${selected.installer.name}.`,
        });
      }
    }).pipe(
      Effect.timeout("30 minutes"),
      Effect.onError(() =>
        input.fileSystem.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore),
      ),
      Effect.onInterrupt(() =>
        input.fileSystem.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore),
      ),
    );

    const previousDownloaded = downloaded;
    downloaded = {
      directory,
      path: target,
      sha256: expectedHash,
      version: selected.customVersion,
      downloadUrl: selected.installer.browser_download_url,
      size: selected.installer.size,
    };
    if (previousDownloaded && previousDownloaded.directory !== directory) {
      yield* input.fileSystem
        .remove(previousDownloaded.directory, { recursive: true, force: true })
        .pipe(Effect.ignore);
    }
    emit("update-downloaded", {
      version: selected.customVersion,
      downloadedFile: target,
    });
  }).pipe(
    Effect.mapError(
      (cause) =>
        new ElectronUpdater.ElectronUpdaterDownloadUpdateError({
          channel: currentChannel,
          cause,
        }),
    ),
  );

  const quitAndInstallCustomBuild = Effect.fn("desktop.customBuildUpdater.quitAndInstall")(
    function* ({
      isSilent,
      isForceRunAfter,
    }: {
      readonly isSilent: boolean;
      readonly isForceRunAfter: boolean;
    }) {
      const current = downloaded;
      if (!current) {
        return yield* new CustomBuildUpdaterError({
          detail: "No downloaded custom build installer is available.",
        });
      }
      const actualHash = yield* hashFile(current.path);
      if (actualHash !== current.sha256) {
        downloaded = null;
        yield* input.fileSystem
          .remove(current.directory, { recursive: true, force: true })
          .pipe(Effect.ignore);
        return yield* new CustomBuildUpdaterError({
          detail: "Downloaded custom build installer checksum mismatch.",
        });
      }

      const args = ["--updated"];
      if (isSilent) args.push("/S");
      if (isForceRunAfter) args.push("--force-run");

      yield* launchInstaller(current.path, args);
      yield* input.electronApp.quit;
    },
    (effect, { isSilent, isForceRunAfter }) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
              channel: currentChannel,
              isSilent,
              isForceRunAfter,
              cause,
            }),
        ),
      ),
  );

  return {
    ...input.baseUpdater,
    setChannel: (channel) =>
      Effect.sync(() => {
        currentChannel = channel;
      }).pipe(Effect.andThen(input.baseUpdater.setChannel(channel))),
    checkForUpdates: (manualInstall) =>
      usingCustomBuild() ? checkCustomBuild : input.baseUpdater.checkForUpdates(manualInstall),
    downloadUpdate: Effect.suspend(() =>
      usingCustomBuild() ? downloadCustomBuild : input.baseUpdater.downloadUpdate,
    ),
    quitAndInstall: (options) =>
      usingCustomBuild()
        ? quitAndInstallCustomBuild(options)
        : input.baseUpdater.quitAndInstall(options),
    on: (eventName, listener) => {
      const untyped = listener as unknown as (...args: ReadonlyArray<unknown>) => void;
      return Effect.acquireRelease(
        Effect.sync(() => {
          const eventListeners = listeners.get(eventName) ?? new Set();
          eventListeners.add(untyped);
          listeners.set(eventName, eventListeners);
        }),
        () =>
          Effect.sync(() => {
            const eventListeners = listeners.get(eventName);
            if (!eventListeners) return;
            eventListeners.delete(untyped);
            if (eventListeners.size === 0) listeners.delete(eventName);
          }),
      ).pipe(Effect.andThen(input.baseUpdater.on(eventName, listener)));
    },
  };
}
