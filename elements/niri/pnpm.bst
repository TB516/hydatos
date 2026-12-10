kind: manual
description: pnpm package manager for offline BuildStream builds

sources:
- kind: tar
  url: github:pnpm/pnpm/releases/download/v12.28.0/pnpm-linux-x64.tar.gz
  base-dir: ''
  ref: 1ff4db79e0b3d029189e7c1ae8e23e7de1ea0136f180e7e87fcbb283af1e0ee4

build-depends:
- dakota.bst:freedesktop-sdk.bst:public-stacks/runtime-gnu.bst

depends:
- dakota.bst:freedesktop-sdk.bst:public-stacks/runtime-minimal.bst

variables:
  strip-binaries: ''

config:
  install-commands:
  - install -Dm755 pnpm "%{install-root}%{libexecdir}/pnpm/pnpm"
  - cp -a dist "%{install-root}%{libexecdir}/pnpm/dist"
  - install -d "%{install-root}%{bindir}"
  - ln -s "%{libexecdir}/pnpm/pnpm" "%{install-root}%{bindir}/pnpm"
