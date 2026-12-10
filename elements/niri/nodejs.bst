kind: manual
description: Node.js runtime for Hydatos desktop components, kept off PATH

sources:
- kind: tar
  url: nodejs:v26.15.0/node-v26.15.0-linux-x64.tar.xz
  ref: 8cca2e7a67e8e7d21ba7929638b18c5ad1c77a3229c1105b687dd1522b7c3fc6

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
