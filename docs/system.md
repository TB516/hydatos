# What's in the OS

How the installed system behaves and what it includes. See the [build guide](building.md) for how the image is built.

## Desktop

The desktop is GNOME 51 with GDM; see [the GNOME session](#gnome-session) below. Native desktop apps are Files, Disks and Ghostty, alongside the GNOME platform libraries, portals and the oo7 keyring. Modern network printers are discovered automatically through Avahi; printer setup and Thunderbolt device authorization work in GNOME Settings (with CUPS's web page at `http://localhost:631` and `boltctl` also available).

GDM is the login screen and lists people from AccountsService and `systemd-homed`. Its PAM configuration unlocks the oo7 keyring on login through `pam_oo7`, and `passwd` re-encrypts it on password changes through Dakota's `bluefin/oo7-passwd-pam.bst`. The shared `/etc/pam.d/password-auth` and `system-auth` stacks, which GDM, the lock screen, `sudo`, `su` and polkit use, replace freedesktop-sdk's copies to match Fedora authselect's `systemd-homed` handling: when homed refuses a password or account (wrong password, too many attempts, locked or expired), the attempt fails instead of falling through to `pam_unix`, so homed's rate limit holds. `sudo`, `su` and polkit ask for an enrolled fingerprint before the password. Accounts outside homed still use `pam_unix`. `pam_faildelay` adds a delay of about 2 seconds to every failed attempt. To keep the boot-to-login handoff dark, the kernel hides the console cursor (`vt.global_cursor_default=0`, which also hides the cursor on text consoles), and Plymouth shows the firmware logo with a plain spinner. On a fresh install, `systemd-homed-firstboot` creates the first account on the console; see [installer releases](installer.md).

Ghostty is the preferred terminal, including Ctrl+Alt+T. The build installs its resources through Dakota's full Ghostty recipe. A local filter preserves that cached artifact and permits its bundled `terminfo/g/ghostty` entry to replace ncurses' copy. It repeats Ghostty's runtime dependencies because BuildStream filters do not inherit them; review that short list when updating Dakota. The local configuration selects Ghostty through `xdg-terminal-exec`. It imposes no prompt, font or shell framework.

## Apps

At each boot, `flatpak-preinstall.service` runs `flatpak preinstall --system --noninteractive` after the network-online target. It reads `files/system/usr/share/flatpak/preinstall.d/default-apps.preinstall` and uses the Flathub remote declaration supplied by GNOME. Failed attempts retry every 15 minutes, including when the machine starts offline; the service stops retrying after success.

Flatpak tracks preinstalled apps itself and respects manual uninstalls. Changes to the declarations take effect on the next run, including removal of previously managed apps that are no longer declared. There is no separate installation marker or shell installer. Each Flatpak declares its own runtime. Bazaar can manage subsequent Flatpak updates. To retry immediately, run `sudo systemctl restart flatpak-preinstall.service`.

The default Flatpaks are Bazaar, Mission Center, Sushi (`org.gnome.NautilusPreviewer`), Extension Manager, Refine, Flatseal, Logs, GNOME Firmware and GNOME Calculator. Extension Manager manages GNOME Shell extensions; Refine exposes GNOME settings and experimental features; Flatseal reviews and changes Flatpak permissions; Logs reads the systemd journal; GNOME Calculator also provides math and unit conversions in GNOME Overview search. GNOME Firmware talks to the host fwupd service. Sushi exports the D-Bus service used by Files for spacebar previews. Its current Flathub build grants read access to the home directory; previews on removable drives or network mounts may need additional permissions.

## Development

Most development happens on the host with tools installed through mise. Apps shipped as Flatpaks are built with Flatpak Builder, so they build and run in the runtime they ship with. Containers are for projects that need exact reproducibility or packages from another distro.

Image composition excludes only debug files and freedesktop-sdk's static library blocklist, so the image keeps the development domain: headers, unversioned `.so` links, pkg-config and GIR files, static libraries, some installed tests, and tools upstream classifies as development files. `core/flatpak-builder.bst` groups Flatpak Builder with the host tools it calls, such as `appstreamcli`, the desktop-file utilities, `patch`, `strip`, `eu-strip` and `eu-elfcompress`. GCC, binutils and pkgconf come from freedesktop-sdk so host builds link against the image's own glibc; mise's compilers bring an older glibc. Meson, CMake, Ninja and Make stay in mise.

Podman is the only container engine. `podman compose` runs the bundled Docker Compose against Podman's API socket. The image enables `podman.socket` for every user so the API starts on demand, and Compose builds use its classic builder through Podman. Dev container tools that support Podman, such as Zed with `use_podman` enabled, use the same path. Distrobox uses its upstream autodetection, which selects Podman, and runs rootless by default for regular users. No image-level Distrobox configuration overrides that choice.

`mise-bootstrap.service` runs at user login, waits up to an hour for NetworkManager to report a connection without holding up the session, and uses the official `https://mise.run` installer to install mise into `~/.local/bin/mise`. The installer selects the release and verifies its download. System accounts are excluded. An existing file at that path skips installation; failures retry every 15 minutes while the user manager is running. A successful installation is left alone on subsequent logins. Removing the binary makes it eligible for installation again; use `systemctl --user mask --now mise-bootstrap.service` to opt out first.

The image supplies Bash activation through `/etc/profile.d/mise.sh` and adds mise and its shims to the desktop session's PATH through `environment.d`. Open a new terminal after installation finishes. Other shells need their own mise activation configuration. To inspect or retry installation, use `journalctl --user -u mise-bootstrap.service` or `systemctl --user restart mise-bootstrap.service`. No tools are installed automatically, and subsequent mise and tool upgrades remain user-managed.

`10-xdg.conf` in `/usr/lib/environment.d` sets the standard XDG base directory defaults for user services and desktop applications. `/etc/profile.d/10-xdg.sh` supplies the same defaults to SSH and text-console login shells. Both fill unset or empty values and preserve existing overrides, including Flatpak search paths. The home defaults are `~/.config`, `~/.local/share`, `~/.local/state` and `~/.cache`; system search defaults are `/etc/xdg` and `/usr/local/share:/usr/share`. These files run before the corresponding mise configuration. `XDG_RUNTIME_DIR` remains session-managed. To override desktop defaults, use a later file such as `~/.config/environment.d/90-local.conf`, then log out and back in. Custom shell overrides belong in the user's shell startup files; environment.d overrides do not automatically carry over to SSH. Non-interactive SSH commands may not read `/etc/profile`.

## Services

The system and user D-Bus buses run on `dbus-broker`. `/usr/lib/systemd/{system,user}/dbus.service` are links to `dbus-broker.service`, so fresh installs and bootc upgrades switch with no `/etc` change. The reference `dbus` package stays installed for `libdbus`, `dbus-send`, `dbus-run-session` and private test buses.

`update-ca-trust.service` rebuilds the extracted CA bundles early in every boot. bootc keeps locally changed `/etc` files across upgrades, and adding a local CA with `update-ca-trust` changes those bundles, so without this refresh such systems would keep their old bundles and miss certificate changes from image updates. Local sources in `/etc/pki/ca-trust/source` are preserved.

Tailscale starts without enrollment. Run `sudo tailscale up` after installing. Its machine state belongs in writable `/var`, never in the image definition.

Libvirt uses socket activation and Dakota's dedicated QEMU account settings. QEMU supplies UEFI guest firmware, including a Secure Boot variant, under `/usr/share/qemu` with metadata for libvirt's firmware discovery. The separate `/usr/share/ovmf` package is not included. Existing guests with explicit paths there need their firmware configuration reviewed before an upgrade; preserve their firmware variables when planning a migration. No VM GUI frontend is preinstalled.

The image includes GNOME's fwupd recipe, as Dakota does. `fwupdmgr` checks and applies supported device firmware updates; GNOME Firmware provides the desktop interface as a Flatpak. UEFI capsule updates depend on the machine firmware and access to the installed EFI system partition, so test device detection and staging on physical hardware before relying on them.

## Updates

To inspect updates, stage one manually, or roll back:

```sh
sudo bootc status
sudo bootc upgrade
# Reboot when ready to use the staged deployment.
sudo bootc rollback
```

The definition also enables background bootc staging for the next user-initiated reboot. See [automation](automation.md#setup) for the schedule. Flatpak updates are separate; use Bazaar or `flatpak update`. GNOME sysupdate units remain disabled. User accounts use `systemd-homed` (`systemd-homed.service`, `systemd-homed-activate.service` and `systemd-homed-firstboot.service`). On a fresh install with no regular user yet, `systemd-homed-firstboot` prompts on the console for the first account and adds it to `wheel`, `libvirt` and `dialout`. A `user@.service` pre-start hook (`/usr/libexec/hydatos/ensure-subids`) allocates a 65,536-ID range in `/etc/subuid` and `/etc/subgid` for human accounts that lack one so rootless Podman and Distrobox work with `systemd-homed`. OS updates do not manage a user's mise executable or tools.

## GNOME session

`core/session.bst` installs GNOME Shell, GDM and GNOME's core session services from Dakota's GNOME junction, and `core/desktop.bst` adds GNOME's SDK platform (the libraries GNOME apps are built against), portals, gvfs and Orca. `oo7-daemon` provides the Secret Service in place of GNOME Keyring.

Alt+Tab switches between individual windows, while Super+Tab switches between applications. Super+E opens the home folder in Files, and Ctrl+Alt+T opens the terminal. Windows show minimize, maximize and close buttons. The default background and lock screen use `/usr/share/backgrounds/hydatos/contours.png`, alongside `flow.png` and `current.png` in the same folder; `core/wallpapers.bst` renders these 3840×2160 PNGs at build time from the SVG sources in `files/wallpapers/hydatos/` with Dakota's cached `rsvg-convert`, and `/usr/share/gnome-background-properties/hydatos.xml` registers all three in GNOME Settings. These defaults live in `90-hydatos.gschema.override`.

Dash to Dock, AppIndicator tray icons, Custom Command Menu, Bazaar Companion, Fuzzy Application Search and Gradia Capture come from Dakota's pinned extension recipes, alongside Hydatos's own `bootc-update-indicator` extension (`core/bootc-update-indicator.bst`), and all are enabled by default, with `disable-extension-version-validation` set to `true` so extensions aren't blocked solely by a stale `shell-version` tag across GNOME updates. The menu sits at the top left and opens About, System Monitor, Settings, Home, Bazaar, Extension Manager and the terminal. Its entries live in the local dconf database (`/etc/dconf/db/local.d/`, compiled when the image is assembled) because the extension loads its own bundled schemas. Dakota's menu recipe also installs distro dconf snippets, but this image's dconf profile only reads the local database. Bazaar Companion adds App Details and Uninstall actions to Flatpak application menus, with App Details opening Bazaar. Fuzzy Application Search adds fuzzy matching to GNOME Overview application search. Gradia Capture adds screenshot annotations; installing Gradia from Bazaar also enables its editor and OCR integration. `bootc-update-indicator` indicates in Quick Settings when a bootc OS update is staged for the next reboot.

These defaults do not replace saved user settings after a rebase. If needed, enable the extensions in Extension Manager and reset the relevant shortcuts in Settings. `gsettings reset <schema> <key>` restores a single default, for example `gsettings reset org.gnome.shell enabled-extensions` for the enabled-extension list. Saved menu customizations take precedence too.
