{
  lib,
  buildNpmPackage,
  fetchurl,
  jq,
  nodejs_24,
}:

buildNpmPackage (finalAttrs: {
  pname = "command-code";
  version = "1.96.3";
  src = fetchurl {
    url = "https://registry.npmjs.org/command-code/-/command-code-${finalAttrs.version}.tgz";
    hash = "sha256-nxNvQ0dw5IENyeNgMfApaQNBhGXduincNvpATxE7jmU=";
  };
  nodejs = nodejs_24;
  npmDepsHash = "sha256-9dGcpf98eY6KpWymnn+frBnKR0vtAlRwbNo2PaDbE7M=";
  npmFlags = [ "--ignore-scripts" ];
  dontNpmBuild = true;
  # npm tarball ships no lock file and keeps private monorepo dev deps;
  # vendored lock matches the stripped manifest.
  postPatch = ''
    ${lib.getExe jq} 'del(.devDependencies, .scripts)' package.json > package.json.tmp
    mv package.json.tmp package.json
    cp ${./command-code-package-lock.json} package-lock.json
  '';

  meta = {
    description = "Command Code, coding agent that learns your coding taste";
    homepage = "https://commandcode.ai";
    license = lib.licenses.unfree;
    mainProgram = "command-code";
  };
})
