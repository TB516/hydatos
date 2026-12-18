kind: manual
description: GNOME Shell extension indicating staged bootc OS updates

sources:
- kind: zip
  base-dir: ""
  # renovate: datasource=github-release-attachments depName=TB516/bootc-update-indicator
  url: github:TB516/bootc-update-indicator/releases/download/v1.0.0/bootc-update-indicator@tb516.github.io.shell-extension.zip
  ref: a392e579f8d6cbd7cb54680c7ec38d7c49bf2f4f2de60d0d0e1f123b1dfc7fc3

build-depends:
- dakota.bst:freedesktop-sdk.bst:public-stacks/runtime-gnu.bst
- dakota.bst:freedesktop-sdk.bst:components/jq.bst

depends:
- dakota.bst:gnome-build-meta.bst:core/gnome-shell.bst

runtime-depends:
- dakota.bst:gnome-build-meta.bst:sdk/glib.bst

variables:
  uuid: bootc-update-indicator@tb516.github.io
  strip-binaries: ""

config:
  install-commands:
  - |
    # Check against the GNOME Shell major version we are building for.
    shell_version="$(gnome-shell --version)"
    shell_major="${shell_version#GNOME Shell }"
    shell_major="${shell_major%%.*}"
    [[ "$shell_major" =~ ^[0-9]+$ ]]
    jq -e --arg uuid "%{uuid}" --arg major "$shell_major" \
      '.uuid == $uuid and (."shell-version" | index($major) != null)' \
      metadata.json > /dev/null

    dest="%{install-root}%{datadir}/gnome-shell/extensions/%{uuid}"
    install -d "$dest" "%{install-root}%{datadir}/glib-2.0/schemas"
    cp -R ./* "$dest/"

    # Install the schema into the system dir only so glib's integration hook
    # compiles it and gschema overrides apply (GNOME Shell falls back here
    # when the extension directory has no schemas/ subfolder).
    mv "$dest/schemas/org.gnome.shell.extensions.bootc-update-indicator.gschema.xml" \
      "%{install-root}%{datadir}/glib-2.0/schemas/"
    rmdir "$dest/schemas"
  - |
    %{install-extra}
