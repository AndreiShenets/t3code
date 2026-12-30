import * as Schema from "effect/Schema";
import { cliReleaseChannelOf } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";

export const CUSTOM_BUILD_REPOSITORY = "AndreiShenets/t3code";
export const UPSTREAM_RELEASE_REPOSITORY = "pingdotgg/t3code";

export function formatCustomBuildVersion(appVersion: string, stamp: string): string {
  return `${appVersion}-as-custom.${stamp}`;
}

export const CustomBuildReleases = Schema.Array(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.Boolean,
    published_at: Schema.optional(Schema.NullOr(Schema.String)),
    body: Schema.optional(Schema.NullOr(Schema.String)),
    assets: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        size: Schema.Number,
        browser_download_url: Schema.String,
      }),
    ),
  }),
);

export type SelectedCustomBuild = NonNullable<ReturnType<typeof selectCustomBuild>>;

export function selectCustomBuild(releases: typeof CustomBuildReleases.Type) {
  return (
    releases
      .flatMap((release) => {
        const match = /^as-custom-v(\d+\.\d+\.\d+)-(\d{12})$/.exec(release.tag_name);
        if (release.draft || !match) return [];
        const [, version, stamp] = match;
        const prefix = `https://github.com/${CUSTOM_BUILD_REPOSITORY}/releases/download/${release.tag_name}/`;
        const suffix = `${version}-${stamp}-x64.exe`;
        const matchesAsset = (asset: (typeof release.assets)[number], name: string) =>
          asset.name === name && asset.browser_download_url === `${prefix}${name}`;
        const installer =
          release.assets.find(
            (asset) => asset.size > 0 && matchesAsset(asset, `AS-Code-${suffix}`),
          ) ??
          release.assets.find(
            (asset) => asset.size > 0 && matchesAsset(asset, `T3-Code-AS-Custom-${suffix}`),
          );
        const checksums = release.assets.find((asset) => matchesAsset(asset, "SHA256SUMS"));
        if (!installer || !checksums) {
          return [];
        }
        return [
          {
            version: version!,
            stamp: stamp!,
            customVersion: formatCustomBuildVersion(version!, stamp!),
            publishedAt: release.published_at ?? undefined,
            body: release.body ?? undefined,
            installer,
            checksums,
          },
        ];
      })
      .toSorted((left, right) => right.stamp.localeCompare(left.stamp))[0] ?? null
  );
}

export function customBuildChecksum(text: string, name: string) {
  const entries = text
    .split(/\r?\n/)
    .map((line) => /^([a-f\d]{64}) [ *](.+)$/i.exec(line))
    .filter((match) => match?.[2] === name);
  return entries.length === 1 ? entries[0]![1]!.toLowerCase() : null;
}

export const UpstreamReleases = Schema.Array(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.Boolean,
    published_at: Schema.optional(Schema.NullOr(Schema.String)),
    body: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);

const HAS_TIMEZONE = /(?:Z|[+-]\d{2}:\d{2})$/i;

function parseIsoTimestamp(value: string | null | undefined): number | null {
  if (!value || !HAS_TIMEZONE.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function extractTargetUpstreamNightly(body: string | null | undefined): string | null {
  if (!body) return null;
  const match = /Upstream nightly:\s*\[?v?(\d+\.\d+\.\d+-nightly\.\d{8}\.\d+)\]?/i.exec(body);
  return match?.[1] ?? null;
}

export function extractFrozenTimestamp(body: string | null | undefined): string | null {
  if (!body) return null;
  const match = /Frozen timestamp:\s*`?([^`\s.;]+)`?/i.exec(body);
  const candidate = match?.[1];
  return candidate && parseIsoTimestamp(candidate) !== null ? candidate : null;
}

export function selectCustomBuildByStamp(
  releases: typeof CustomBuildReleases.Type,
  stamp: string,
): { readonly publishedAt: string | undefined; readonly body: string | undefined } | null {
  for (const release of releases) {
    const match = /^as-custom-v(\d+\.\d+\.\d+)-(\d{12})$/.exec(release.tag_name);
    if (!release.draft && match?.[2] === stamp) {
      return {
        publishedAt: release.published_at ?? undefined,
        body: release.body ?? undefined,
      };
    }
  }
  return null;
}

export function selectUpstreamReleaseNotes(
  releases: typeof UpstreamReleases.Type,
  input: {
    readonly currentTimestamp: string | null;
    readonly currentBody?: string | undefined;
    readonly targetBody: string | undefined;
    readonly targetPublishedAt: string | undefined;
  },
): ReadonlyArray<{
  readonly version: string;
  readonly note: string | null | undefined;
  readonly releasedAt?: string | undefined;
}> {
  const currentNightly = extractTargetUpstreamNightly(input.currentBody);
  const currentTime = parseIsoTimestamp(
    extractFrozenTimestamp(input.currentBody) ?? input.currentTimestamp,
  );
  const targetNightly = extractTargetUpstreamNightly(input.targetBody);
  const targetTime = parseIsoTimestamp(
    extractFrozenTimestamp(input.targetBody) ?? input.targetPublishedAt,
  );

  const matching = releases
    .flatMap((release) => {
      if (release.draft || !release.tag_name.startsWith("v")) return [];
      const version = release.tag_name.slice(1);
      if (cliReleaseChannelOf(version) !== "nightly") return [];

      if (currentNightly !== null) {
        if (compareSemverVersions(version, currentNightly) <= 0) return [];
        if (targetNightly !== null) {
          if (compareSemverVersions(version, targetNightly) > 0) return [];
        } else {
          const publishedTime = parseIsoTimestamp(release.published_at);
          if (targetTime !== null && (publishedTime === null || publishedTime > targetTime)) {
            return [];
          }
        }
      } else if (currentTime === null) {
        if (targetNightly !== null && version !== targetNightly) return [];
        if (targetNightly === null) return [];
      } else {
        const publishedTime = parseIsoTimestamp(release.published_at);
        if (publishedTime === null || publishedTime <= currentTime) return [];
        if (targetNightly !== null) {
          if (compareSemverVersions(version, targetNightly) > 0) return [];
        } else if (targetTime !== null && publishedTime > targetTime) {
          return [];
        }
      }

      return [
        {
          version,
          note: release.body,
          ...(release.published_at ? { releasedAt: release.published_at } : {}),
        },
      ];
    })
    .toSorted((left, right) => compareSemverVersions(right.version, left.version));

  return matching;
}
