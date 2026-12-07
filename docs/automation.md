# Dependency updates and publishing

`update-dependencies.yml` runs daily or manually with two jobs: `renovate` (tracks Dakota, container tools, BuildStream plugins, `dakota-iso` and GitHub Actions) and `buildstream-sources` (posts Dakota impact summaries on Renovate PRs, keeps `gtk4-layer-shell-gir` synced on Dakota PRs, and tracks the local `elements/niri/*` packages). `build.yml` runs on pushes to `main` (including merged PRs) or manual dispatch on `main`; it builds the OS, runs `bootc container lint`, and publishes `latest`, `sha-<commit>` and `YYYYMMDD.N` version tags. `installer.yml` runs only when manually dispatched and publishes an installer prerelease. `pull-request.yml` runs read-only checks on PRs (script syntax, `renovate.json`, BuildStream graph resolution, and `gtk4-layer-shell-gir` version sync); it does not build the OS or post comments.

The version uses the UTC date when the build starts. `N` is one more than the largest matching version tag already published to GHCR, so the first published image on September 21, 2026 is `20260921.1`. Failed and cancelled builds do not reserve a number. A rerun only advances the counter if its previous attempt published the version tag. CI writes this version into the image before BuildStream starts. It appears in `os-release`, the OCI metadata and the boot image selector as the OS name and version, for example `Hydatos 20260921.1`.

Publication uses Red Hat's `push-to-registry` Action. It reuses the image already imported into Podman for bootc validation, then publishes the version, commit and `latest` tags. The workflow reads the repository from `image-repository` in `include/image.yml`. Renovate tracks the publishing Action's pinned revision.

## Image layers

The build workflow runs Chunkah after exporting the BuildStream image, then validates and publishes the result. Chunkah splits the filesystem into OCI layers so registry pushes and bootc upgrades can reuse unchanged layers. It adds packaging work and disk usage in CI; it does not speed up compilation.

`include/chunkah-image.txt` pins the tool. Renovate updates its tag and digest using the same rule as the BuildStream builder image.

The workflow passes the original image configuration to Chunkah to preserve labels, including the bootc label. It writes an OCI directory directly and uses the workflow start time for the OCI creation timestamp reported by bootc. BuildStream has already normalized filesystem mtimes, so this does not prevent layer reuse. The workflow checks the resulting metadata before importing the image. The 128-layer limit follows upstream's recommendation for large bootc images.

Our image has no RPM package database for package grouping. Chunkah's built-in large-file detection supplies components, while smaller unclaimed files remain grouped together. We do not add Dakota's custom BuildStream component metadata.

References: [Chunkah usage](https://github.com/coreos/chunkah/blob/main/README.md) and [fallback component detection](https://github.com/coreos/chunkah/blob/main/src/components/bigfiles.rs).

## Setup

Installed systems enable `bootc-fetch-apply-updates.timer`. The upstream schedule checks after one hour of uptime and eight hours after the previous run, with up to two hours of randomized delay. Local drop-ins select the composefs boot condition and run `bootc upgrade --quiet`, staging updates for the next user-initiated reboot. They do not reboot automatically. This requires a working registry update origin.

Renovate runs as the `tbot516` GitHub App, installed only on selected repositories including this one. The app has read/write access to Contents, Pull requests, Issues and Workflows, and read access to Checks and Commit statuses. Store its client ID as the Actions variable `BOT_CLIENT_ID` and its private key as the Actions secret `BOT_PRIVATE_KEY`. Each run creates a one-hour token for this repository, so nothing needs renewing. Renovate uses Issues for its dashboard and Workflows to update pinned Actions. Its PRs and commits are credited to `tbot516[bot]`. Image publication uses GitHub's built-in workflow token.

Keep the GHCR package public so installed systems can fetch updates without credentials.

## Image signing

Installed systems only accept updates from the image repository that carry a valid signature from this project's key. Other images, such as Bluefin or Dakota, are unaffected and can still be rebased to.

The build workflow publishes with `redhat-actions/push-to-registry`, which has Podman sign the image during the push using the `COSIGN_PRIVATE_KEY` Actions secret. Podman stores the signature next to the image in GHCR as a `sha256-<digest>.sig` tag. A cosign step then checks that signature against the public key shipped in the image, so a secret that doesn't match fails the build. The key has no password, because the password would sit in the same secrets store.

`/etc/containers/policy.json` requires that signature for this repository, using the public key at `/etc/pki/containers/os-image.pub`. `/etc/containers/registries.d/os-image.yaml` tells bootc and Podman where the signatures are stored. `elements/core/image-signing.bst` writes both files for the repository in `include/image.yml`; the build workflow copies the second one from the built image to sign its push. bootc checks the signature with the key from the currently running image before accepting an update, and refuses unsigned images or images signed with another key.

If signing fails, the build fails. Any tag published without a valid signature is rejected by installed systems, which keep their current image until a later build signs successfully. In an emergency, a system can accept unsigned updates again by removing the image repository's entry from its local `/etc/containers/policy.json`.

To replace the key:

1. Add the new public key next to `os-image.pub` in `files/system/etc/pki/containers`, change the policy's `keyPath` to a `keyPaths` list with both files, and publish. This image is still signed with the old key, and installed systems that boot it trust either key.
2. Replace the `COSIGN_PRIVATE_KEY` secret with the new private key, point the build workflow's verification step at the new public key, and publish.
3. In a later image, remove the old key file and its `keyPaths` entry. A listed key file that is missing makes verification fail.

A system that skipped the step 1 image only trusts the old key. Move it to that image's version tag and reboot, for example `sudo bootc switch --apply ghcr.io/OWNER/IMAGE:20261022.1`. Once it runs that image, `sudo bootc switch ghcr.io/OWNER/IMAGE:latest` works again.

## Adding dependencies

Docker Compose updates through its official binary image. Its BuildStream source uses this annotation:

```yaml
  # renovate: datasource=docker depName=docker.io/docker/compose-bin
  track: v<version>
  ref: sha256:<linux/amd64 manifest digest>
```

Keep the `v` prefix of the release tag. Renovate updates the tag and digest together and preserves the architecture of the existing Linux amd64 manifest pin. BuildStream's Docker source expects a platform manifest rather than a multi-platform index.

The shared BuildStream plugin junctions have their own release tags and commit pins, managed directly by Renovate. The Docker source carries a small compatibility patch shared with other OCI imports, covering HTTP content types, Zstd layers and `sha256:` refs. Review that patch when updating the plugin release.

The Dakota recipe pin follows Dakota's `testing` branch, but only to commits whose Dakota CI build succeeded, so their artifacts are already in the Bluefin cache. A Renovate custom datasource reads the newest `build.yml` push run on `testing` and offers its commit only if that run succeeded. Dakota skips the build for a push when a newer push is already queued, so older successful runs are not trusted. While the newest build is still running or has failed, Renovate reports a lookup warning and leaves the pin alone. GNOME and freedesktop-sdk move with Dakota. Container images and Actions are also tracked; nested component versions remain owned by their upstream junctions.

The kernel image in `elements/core/dakota-boot.bst` independently follows Dakota's `testing` channel with an exact amd64 manifest digest. Kernel, modules, signed EFI binaries and signing certificate come from the same image; the Dakota recipe pin does not have to match its source revision.

## PR impact reports and local package tracking

GitHub Actions TypeScript helpers live under `.github/scripts/` and run directly through `actions/github-script` (no `node_modules` required):

- **Kernel updates (`.github/scripts/kernel-report.ts`):** Runs after Renovate in `update-dependencies.yml`. Refreshes one comment on open Renovate PRs touching `elements/core/dakota-boot.bst` using GHCR image metadata and attached SPDX SBOMs (image build timestamps, Dakota source revisions, kernel versions and changed kernel inputs). Missing SBOMs are retried on the next run.
- **Installer updates (`.github/scripts/installer-report.ts`):** Runs after Renovate in `update-dependencies.yml`. Filters `dakota-iso` PRs to Hydatos-relevant live ISO files (`live/` and `scripts/build-live-squashfs.sh`) and follows `live/src/installer-bundle.lock` one hop to show `tuna-os/bootc-installer` version bumps and release notes.
- **Dakota recipe updates (`.github/scripts/dakota-report.ts`):** Runs in `update-dependencies.yml` (inside `buildstream-sources`, after Renovate) for open Renovate PRs touching `elements/dakota.bst`. If Dakota bumped `bluefin/gtk4-layer-shell.bst`, it commits the matching `elements/niri/gtk4-layer-shell-gir.bst` update onto that Dakota PR branch so both land atomically; then it compares `bst show` cache keys between base and head to report only Hydatos-affected package version bumps, base runtime updates (`gnome-build-meta`, `freedesktop-sdk`) and relevant Dakota commit titles, skipping BuildStream if the current PR revision already has a report. Its `gtk4-layer-shell` version-sync check also runs as a read-only guardrail in `pull-request.yml`.
- **Local BuildStream sources (`.github/scripts/update-sources.ts`):** Runs daily in `update-dependencies.yml` inside the shared `.github/actions/setup-bst` environment. Checks latest stable releases for `niri`, `hydatos-shell`, `greetd`, `regreet`, `wl-clip-persist`, `nodejs` and `pnpm`, runs `./scripts/bst source track` to refresh locked refs, and opens PRs with upstream release notes (or commit titles for tag-only repos).

Renovate groups and automerges GitHub Actions updates (including its own `renovate-version`) weekly on Mondays with a 1-day release-age cooldown whenever they don't touch `build.yml` or `pull-request.yml`, so automatic merges never skip PR checks or start an OS build. It squash-merges them without waiting for checks; GitHub's auto-merge setting stays off. All other updates run daily with no release-age delay and stay open for manual review, requesting a review from `TB516`.

Review Dakota and package updates before merging. The OS build starts after merging, so PR checks validate the graph and metadata without compiling or booting the image.
