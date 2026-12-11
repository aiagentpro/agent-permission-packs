#!/bin/sh
# Download the pinned OPA binary into .tools/opa and verify its checksum.
# Usage: sh tools/scripts/install-opa.sh
set -eu
. "$(dirname "$0")/../../config/tools.env"
os=$(uname -s | tr '[:upper:]' '[:lower:]')
arch=$(uname -m)
case "$arch" in x86_64|amd64) arch=amd64 ;; arm64|aarch64) arch=arm64 ;; *) echo "unsupported arch $arch" >&2; exit 1 ;; esac
case "$os" in linux) asset="opa_linux_${arch}_static" ;; darwin) asset="opa_darwin_${arch}" ;; *) echo "unsupported OS $os; install OPA $OPA_VERSION yourself" >&2; exit 1 ;; esac
dir="$(dirname "$0")/../../.tools"
mkdir -p "$dir"
if [ -x "$dir/opa" ] && "$dir/opa" version | grep -q "Version: $OPA_VERSION"; then echo "opa $OPA_VERSION already installed"; exit 0; fi
base="https://github.com/open-policy-agent/opa/releases/download/v${OPA_VERSION}"
curl -fsSL "$base/$asset" -o "$dir/opa.download"
expected=$(curl -fsSL "$base/$asset.sha256" | awk '{print $1}')
actual=$(shasum -a 256 "$dir/opa.download" 2>/dev/null | awk '{print $1}' || sha256sum "$dir/opa.download" | awk '{print $1}')
[ "$expected" = "$actual" ] || { echo "checksum mismatch for $asset" >&2; rm -f "$dir/opa.download"; exit 1; }
mv "$dir/opa.download" "$dir/opa"
chmod +x "$dir/opa"
"$dir/opa" version | head -1
