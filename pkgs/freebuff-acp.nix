# Agent Client Protocol (ACP) server for Freebuff: drives the official
# freebuff CLI in a pseudo-terminal and exposes it over stdio JSON-RPC, so ACP
# hosts such as T3 Code can run Freebuff as an agent.
{
  lib,
  stdenvNoCC,
  fetchFromGitHub,
  nodejs_24,
  makeWrapper,
  util-linux,
  freebuff ? null,
}:

stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "freebuff-acp";
  version = "0.1.0-unstable-2026-12-17";

  src = fetchFromGitHub {
    owner = "nikiz8485";
    repo = "freebuff-acp";
    rev = "ee652597a5957b504fd69c951562cbaca3de4cd6";
    hash = "sha256-r1M0lqxZwKSkxsGpl3UJqlEFgkQ+FSU+j4g88HWkI2o=";
  };

  patches = [ ./freebuff-acp-session-slot.patch ];

  nativeBuildInputs = [ makeWrapper ];

  dontBuild = true;

  installPhase = ''
    runHook preInstall
    mkdir -p $out/lib/freebuff-acp
    cp -r src package.json README.md LICENSE $out/lib/freebuff-acp/
    makeWrapper ${lib.getExe nodejs_24} $out/bin/freebuff-acp \
      --add-flags "$out/lib/freebuff-acp/src/cli.mjs" \
      --prefix PATH : ${lib.makeBinPath ([ util-linux nodejs_24 ] ++ lib.optional (freebuff != null) freebuff)} \
      ${lib.optionalString (freebuff != null) "--set-default FREEBUFF_ACP_BIN ${lib.getExe freebuff}"}
    runHook postInstall
  '';

  meta = {
    description = "Agent Client Protocol server for the Freebuff CLI";
    homepage = "https://github.com/nikiz8485/freebuff-acp";
    license = lib.licenses.mit;
    mainProgram = "freebuff-acp";
  };
})
