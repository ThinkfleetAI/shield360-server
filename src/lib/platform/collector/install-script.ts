// The install scripts served by /api/cli/install.sh and /api/cli/install.ps1.
//
// Each one downloads the CLI for the machine's platform from this server,
// enrolls it with the organisation's install key, and installs the collector
// and hooks for whichever coding agents are on the machine. The install key is
// passed in the environment, never as an argument, so it stays out of the
// process table and shell history.
//
// The binary is checked against the sha256 this server publishes at
// /api/cli/targets before anything runs it, with the same rules as the
// binary-only installers (cli/scripts/install.sh, install.ps1): a mismatch is
// refused, and so is a binary with no published checksum unless
// SHIELD360_SKIP_CHECKSUM=1.
//
// The scripts are template literals: a backslash the script needs is written
// twice here, or JavaScript eats it (\" becomes ", \<newline> joins lines).

export const INSTALL_SCRIPTS = ["install.sh", "install.ps1"];

export function installScript(script: string, serverOrigin: string): string {
	return script === "install.ps1"
		? powershellScript(serverOrigin)
		: shellScript(serverOrigin);
}

function shellScript(server: string): string {
	return `#!/bin/sh
# Shield360 collector installer for macOS and Linux.
#
#   curl -fsSL ${server}/api/cli/install.sh | SHIELD360_INSTALL_KEY=<key> sh
#
# Installs to ~/.shield360/bin, enrolls this machine, starts the collector and
# installs hooks for the coding agents found here. Needs no administrator.
set -eu

SERVER="\${SHIELD360_URL:-${server}}"
INSTALL_DIR="\${SHIELD360_INSTALL_DIR:-$HOME/.shield360/bin}"

if [ -z "\${SHIELD360_INSTALL_KEY:-}" ]; then
  echo "SHIELD360_INSTALL_KEY is not set." >&2
  echo "Get the install key from Shield360 (Settings → Collection & deployment) and run:" >&2
  echo "  curl -fsSL $SERVER/api/cli/install.sh | SHIELD360_INSTALL_KEY=<key> sh" >&2
  exit 1
fi

case "$(uname -s)" in
  Darwin) OS=darwin ;;
  Linux)  OS=linux ;;
  *) echo "Unsupported operating system: $(uname -s)" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64|aarch64) ARCH=arm64 ;;
  x86_64|amd64)  ARCH=amd64 ;;
  *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

TARGET="shield360-$OS-$ARCH"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# The sha256 this server publishes for the binary. The targets list is one
# JSON object per platform: join it onto one line, break it on braces, keep
# this platform's object and read its sha256.
if ! TARGETS="$(curl -fsSL "$SERVER/api/cli/targets")"; then
  echo "Could not reach $SERVER/api/cli/targets." >&2
  exit 1
fi
EXPECTED="$(printf '%s' "$TARGETS" | tr -d '\\r\\n' | tr '{}' '\\n\\n' \\
  | grep "\\"file\\"[[:space:]]*:[[:space:]]*\\"$TARGET\\"" | head -n 1 \\
  | grep -o '"sha256"[[:space:]]*:[[:space:]]*"[0-9a-fA-F]*"' \\
  | grep -o '[0-9a-fA-F]\\{64\\}' | head -n 1 | tr 'A-F' 'a-f')"
if command -v sha256sum >/dev/null 2>&1; then
  SHA256="sha256sum"
elif command -v shasum >/dev/null 2>&1; then
  SHA256="shasum -a 256"
else
  SHA256=""
fi
SKIP_CHECKSUM="\${SHIELD360_SKIP_CHECKSUM:-0}"
if [ -z "$EXPECTED" ] && [ "$SKIP_CHECKSUM" != "1" ]; then
  echo "$SERVER publishes no sha256 for $TARGET, so the download cannot be verified." >&2
  echo "Set SHIELD360_SKIP_CHECKSUM=1 to install it anyway." >&2
  exit 1
fi
if [ -z "$SHA256" ] && [ "$SKIP_CHECKSUM" != "1" ]; then
  echo "No sha256sum or shasum command found, so the download cannot be verified." >&2
  echo "Install one, or set SHIELD360_SKIP_CHECKSUM=1." >&2
  exit 1
fi

echo "Downloading $TARGET from $SERVER..."
if ! curl -fsSL "$SERVER/api/cli/download/$TARGET" -o "$TMP/shield360"; then
  echo "Could not download $TARGET from $SERVER." >&2
  exit 1
fi
if [ -n "$EXPECTED" ] && [ -n "$SHA256" ]; then
  ACTUAL="$($SHA256 "$TMP/shield360" | awk '{print tolower($1)}')"
  if [ "$ACTUAL" != "$EXPECTED" ]; then
    echo "Checksum mismatch for $TARGET: expected $EXPECTED, got $ACTUAL. Refusing to install it." >&2
    exit 1
  fi
  echo "Verified sha256 $ACTUAL"
else
  echo "SHIELD360_SKIP_CHECKSUM=1: installing $TARGET without checking its sha256." >&2
fi
chmod +x "$TMP/shield360"

mkdir -p "$INSTALL_DIR"
mv "$TMP/shield360" "$INSTALL_DIR/shield360"
SHIELD360="$INSTALL_DIR/shield360"
echo "Installed $("$SHIELD360" version)"

"$SHIELD360" collector enroll --url "$SERVER"
"$SHIELD360" collector install
# Installs hooks for whichever agents are present; the collector re-checks hourly.
"$SHIELD360" coding install || true

case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *) echo ""; echo "Add $INSTALL_DIR to your PATH to run shield360 directly." ;;
esac
echo ""
echo "Done. Restart any running coding agents so their hooks load."
`;
}

function powershellScript(server: string): string {
	return `# Shield360 collector installer for Windows.
#
#   $env:SHIELD360_INSTALL_KEY = "<key>"
#   iwr -useb ${server}/api/cli/install.ps1 | iex
#
# Installs to %USERPROFILE%\\.shield360\\bin, enrolls this machine, starts the
# collector and installs hooks for the coding agents found here.
$ErrorActionPreference = "Stop"

$server = if ($env:SHIELD360_URL) { $env:SHIELD360_URL } else { "${server}" }
$installDir = if ($env:SHIELD360_INSTALL_DIR) { $env:SHIELD360_INSTALL_DIR } else { Join-Path $env:USERPROFILE ".shield360\\bin" }

if (-not $env:SHIELD360_INSTALL_KEY) {
  Write-Error "SHIELD360_INSTALL_KEY is not set. Get the install key from Shield360 (Settings -> Collection & deployment), then set it and run: iwr -useb $server/api/cli/install.ps1 | iex"
}

$arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "amd64" }
$target = "shield360-windows-$arch.exe"

# The sha256 this server publishes for the binary.
try {
  $targets = Invoke-RestMethod -UseBasicParsing -Uri "$server/api/cli/targets"
} catch {
  throw "Could not reach $server/api/cli/targets: $($_.Exception.Message)"
}
$entry = $targets | Where-Object { $_.file -eq $target } | Select-Object -First 1
$expected = if ($entry -and ([string]$entry.sha256) -match '^[0-9a-fA-F]{64}$') { ([string]$entry.sha256).ToLowerInvariant() } else { "" }
$skipChecksum = $env:SHIELD360_SKIP_CHECKSUM -eq "1"
if (-not $expected -and -not $skipChecksum) {
  throw "$server publishes no sha256 for $target, so the download cannot be verified. Set SHIELD360_SKIP_CHECKSUM=1 to install it anyway."
}

New-Item -ItemType Directory -Force -Path $installDir | Out-Null
$binary = Join-Path $installDir "shield360.exe"
$download = Join-Path $installDir "shield360.exe.download"

Write-Host "Downloading $target from $server..."
Invoke-WebRequest -UseBasicParsing -Uri "$server/api/cli/download/$target" -OutFile $download
if ($expected) {
  $actual = (Get-FileHash -Algorithm SHA256 -Path $download).Hash.ToLowerInvariant()
  if ($actual -ne $expected) {
    Remove-Item -Force $download -ErrorAction SilentlyContinue
    throw "Checksum mismatch for $($target): expected $expected, got $actual. Refusing to install it."
  }
  Write-Host "Verified sha256 $actual"
} else {
  Write-Warning "SHIELD360_SKIP_CHECKSUM=1: installing $target without checking its sha256."
}
Move-Item -Force -Path $download -Destination $binary

Write-Host ("Installed " + (& $binary version))

& $binary collector enroll --url $server
& $binary collector install
# Installs hooks for whichever agents are present; the collector re-checks hourly.
& $binary coding install

$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath -notlike "*$installDir*") {
  [Environment]::SetEnvironmentVariable("Path", "$installDir;$userPath", "User")
  Write-Host "Added $installDir to your PATH (new shells)."
}
Write-Host ""
Write-Host "Done. Restart any running coding agents so their hooks load."
`;
}
