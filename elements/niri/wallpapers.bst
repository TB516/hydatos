kind: manual
description: Hydatos wallpapers rendered from SVG to 4K PNG

# The SVG sources stay small in git; the shell decodes the PNGs much faster at
# login. Dakota's librsvg is already in the image graph, so this reuses its
# cached artifact.

build-depends:
- dakota.bst:freedesktop-sdk.bst:public-stacks/buildsystem-make.bst
- dakota.bst:gnome-build-meta.bst:sdk/librsvg.bst

sources:
- kind: local
  path: files/wallpapers/hydatos

variables:
  wallpaper-dir: '%{datadir}/backgrounds/hydatos'

config:
  install-commands:
  - |
    install -d "%{install-root}%{wallpaper-dir}"
    for svg in *.svg; do
      rsvg-convert --width 3840 --height 2160 --format png \
        --output "%{install-root}%{wallpaper-dir}/${svg%.svg}.png" "$svg"
    done
