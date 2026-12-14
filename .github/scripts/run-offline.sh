#!/usr/bin/env bash
# Install toolchains/browsers first. Run test code and all descendants as the
# runner in a fresh network namespace, with no route to the host or Internet.
set -euo pipefail
test "$#" -gt 0
exec sudo /usr/bin/unshare --net -- /bin/sh -eu -c '
  /usr/sbin/ip link set lo up
  uid=$1 gid=$2 home=$3 path=$4
  shift 4
  exec /usr/bin/setpriv --reuid "$uid" --regid "$gid" --init-groups --no-new-privs \
    /usr/bin/env -i HOME="$home" PATH="$path" CI=1 LANG=C.UTF-8 "$@"
' offline "$(id -u)" "$(id -g)" "$HOME" "$PATH" "$@"
