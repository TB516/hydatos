kind: manual
description: pnpm package manager for offline BuildStream builds

sources:
- kind: tar
  url: github:pnpm/pnpm/releases/download/v12.29.0/pnpm-linux-x64.tar.gz
  base-dir: ''
  ref: a53b536f534d100d1b1d7e7409495910bd52b2014a73156ae1dd463db8b61eaf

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
