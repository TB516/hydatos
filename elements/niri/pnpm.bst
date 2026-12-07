kind: manual
description: pnpm package manager for offline BuildStream builds

sources:
- kind: tar
  url: github:pnpm/pnpm/releases/download/v12.26.0/pnpm-linux-x64.tar.gz
  base-dir: ''
  ref: 1b27412c9d86763b5722a6e563c34f894e9ddcfa8f613d8778a476633b4e4402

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
