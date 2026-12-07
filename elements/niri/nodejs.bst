kind: manual
description: Node.js runtime for Hydatos desktop components, kept off PATH

sources:
- kind: tar
  url: nodejs:v26.14.0/node-v26.14.0-linux-x64.tar.xz
  ref: 9d71dc178e15eb59247e7acfc863b1ad501d0c8feffbec81ff775d43cfb0e8f1

build-depends:
- dakota.bst:freedesktop-sdk.bst:public-stacks/runtime-gnu.bst

depends:
- dakota.bst:freedesktop-sdk.bst:public-stacks/runtime-minimal.bst

variables:
  strip-binaries: ''

config:
  install-commands:
  # Keep the runtime off PATH so host development toolchains still come from mise.
  - install -Dm755 bin/node "%{install-root}%{libexecdir}/hydatos/node"
  - install -Dm644 LICENSE "%{install-root}%{datadir}/licenses/hydatos-nodejs/LICENSE"
