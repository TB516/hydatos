kind: manual
description: GNOME Shell extension showing pending bootc OS updates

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
- dakota.bst:gnome-build-meta.bst:sdk/glib.bst

runtime-depends:
- dakota.bst:gnome-build-meta.bst:core/gnome-shell.bst

variables:
  strip-binaries: ""

config:
  install-commands:
  - |
    # Fail the package build rather than relying on disabled Shell validation.
    jq -e '.uuid == "bootc-update-indicator@tb516.github.io" and (."shell-version" | index("51") != null)' metadata.json > /dev/null
    _uuid="$(jq -r .uuid metadata.json)"
    _dest="%{install-root}%{datadir}/gnome-shell/extensions/${_uuid}"
    install -d "${_dest}"

    cp -R ./* "${_dest}/"

    glib-compile-schemas --strict "${_dest}/schemas"

    install -Dm644 schemas/org.gnome.shell.extensions.bootc-update-indicator.gschema.xml \
      "%{install-root}%{datadir}/glib-2.0/schemas/org.gnome.shell.extensions.bootc-update-indicator.gschema.xml"
  - |
    %{install-extra}
