kind: import

# Stage after linux-pam so our PAM stacks replace its own.
runtime-depends:
- dakota.bst:freedesktop-sdk.bst:components/linux-pam.bst

sources:
- kind: local
  path: files/system

config:
  source: /
  target: /

public:
  bst:
    # Replace linux-pam's stacks; see the comment in each file.
    overlap-whitelist:
    - /etc/pam.d/password-auth
    - /etc/pam.d/system-auth
