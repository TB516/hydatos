# Hydatos

Immutable bootc desktop OS (`ghcr.io/tb516/hydatos`) built with BuildStream 2 on top of Bluefin Dakota / GNOME 51 / freedesktop-sdk 26.08, running niri, `hydatos-shell`, ReGreet/greetd, `systemd-homed`, Btrfs + composefs, and Secure Boot.

Read [docs/system.md](docs/system.md) for how the installed OS behaves, [docs/building.md](docs/building.md) for BuildStream architecture and workarounds, [docs/secure-boot.md](docs/secure-boot.md) for Secure Boot, and [docs/automation.md](docs/automation.md) for CI/Renovate.

## Commands

BuildStream runs inside a pinned rootless Podman container (`include/builder-image.txt`) via `./scripts/bst` and `mise` tasks:

- `mise run validate` — check script shell syntax (`bash -n`) and resolve the full BuildStream graph (`oci/image.bst`). Run after every change.
- `mise run graph` — inspect the full pinned BuildStream graph without building.
- `mise run build` — compile the full OS image.
- `mise run export` — check out the built OCI image to `build/image`.
- `mise run vm` — boot the local UEFI/Secure Boot test VM (`build/vm/os.raw`, see [docs/vm.md](docs/vm.md)).
- `./scripts/bst source track <element>` — refresh locked `cargo2`/`pnpm` source refs after bumping a `track` tag on `elements/niri/*`.

## Layout

- **`include/image.yml`** — single source of truth for OS name, ID, version, and GHCR image ref.
- **`elements/dakota.bst`** — pinned Bluefin Dakota junction (provides freedesktop-sdk, GNOME, and Bluefin elements).
- **`elements/core/`** — OS stacks, kernel/Secure Boot import (`dakota-boot.bst`), Ghostty/Disks filters, private Node.js + pnpm, image signing, and config import.
- **`elements/niri/`** — niri, `hydatos-shell`, `wl-clip-persist`, greetd, ReGreet, static `libdisplay-info-0.3`, and standalone `gtk4-layer-shell-gir`.
- **`elements/oci/`** — composefs/bootc OCI image assembly.
- **`files/system/` & `files/niri/`** — static configs, systemd units/presets, PAM files, Flatpak preinstalls, and default wallpapers.
- **`patches/`** — minimal patches for `buildstream-plugins` (OCI zstd/digest) and Dakota (initramfs firmware, `secure-boot` helper).
- **`plugins/sources/pnpm.py`** — local BuildStream source plugin for offline `hydatos-shell` pnpm builds.
- **`installer/`** — Dakota offline installer ISO config (`recipe.json`, `images.json`, `configure-live.d.sh`).

## Key Rules

- **Preserve upstream artifact cache hits.** Never patch `dakota.bst:bluefin/gtk4-layer-shell.bst` directly (it invalidates Ghostty's Zig build cache); GIR data lives separately in `elements/niri/gtk4-layer-shell-gir.bst`.
- **Keep Secure Boot and signing strict.** `core/dakota-boot.bst` must keep verifying upstream signatures and kernel LSM/IOMMU/TPM config; never add a local signing key or fallback to unsigned boot files. Leave `os-image.pub` and `os-image.yaml` filenames stable so installed systems keep validating updates.
- **Keep private Node.js off `PATH`.** `core/nodejs.bst` installs to `/usr/libexec/hydatos/node` so host toolchains stay managed by user `mise`.
- **Update docs when OS behavior or validation changes** ([docs/system.md](docs/system.md), [docs/building.md](docs/building.md), [docs/validation.md](docs/validation.md)).
