# Hydatos

Immutable bootc desktop OS (`ghcr.io/tb516/hydatos`) built with BuildStream 2 on Bluefin Dakota / GNOME 51 / freedesktop-sdk 26.08, running niri, `hydatos-shell` (including its greetd login screen), `systemd-homed`, Btrfs + composefs, and Secure Boot.

Read [docs/system.md](docs/system.md) for OS behavior, [docs/building.md](docs/building.md) for BuildStream architecture and workarounds, [docs/secure-boot.md](docs/secure-boot.md) for Secure Boot, and [docs/automation.md](docs/automation.md) for CI and dependency updates.

## Commands

BuildStream runs inside a pinned rootless Podman container via `./scripts/bst` and `mise` tasks:

- `mise run validate` — check script syntax and resolve the full BuildStream graph. Run after every change.
- `mise run graph` — inspect the full pinned BuildStream graph without building.
- `mise run build` / `mise run export` — compile the OS image and check it out to `build/image`.
- `mise run vm` — boot the local UEFI/Secure Boot test VM (see [docs/vm.md](docs/vm.md)).
- `./scripts/bst source track <element>` — refresh locked source refs after changing a `track` tag on local elements.

## Layout

- **`include/`** — OS metadata (`image.yml`) and pinned container tool images.
- **`elements/dakota.bst`** — pinned Bluefin Dakota junction (provides freedesktop-sdk, GNOME, and Bluefin elements).
- **`elements/core/`** — base OS stacks, kernel/Secure Boot import, native app filters, image signing, and system config.
- **`elements/niri/`** — local niri desktop session packages and runtime tooling.
- **`elements/oci/`** — composefs/bootc OCI image assembly.
- **`files/`** — static configs, systemd units/presets, PAM files, Flatpak preinstalls, and wallpapers.
- **`patches/`** — minimal patches for upstream BuildStream plugins and Dakota.
- **`plugins/`** — local BuildStream source plugins.
- **`scripts/`** — local BuildStream and VM wrappers.
- **`.github/`** — workflows, shared actions, and CI automation scripts (`.github/scripts/`).
- **`installer/`** — offline installer ISO configuration.

## Key Rules

- **Preserve upstream artifact cache hits.** Avoid patching upstream junction elements directly when a separate overlay or filter works (see [docs/building.md](docs/building.md)).
- **Keep Secure Boot and image signing strict.** Always verify upstream boot signatures and kernel security defaults; never introduce a local Secure Boot key, unsigned fallback, or breaking rename of shipped signing files.
- **Keep shell runtime tools off `PATH`.** Install private runtime binaries under `/usr/libexec/hydatos/` so host toolchains stay managed by user `mise`.
- **Keep docs in sync** when OS behavior, CI, or validation changes.
