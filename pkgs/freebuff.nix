# Install the Freebuff CLI; its launcher fetches the prebuilt binary on first run.
{
  lib,
  buildNpmPackage,
  fetchurl,
  jq,
  nodejs_24,
}:

buildNpmPackage (finalAttrs: {
  pname = "freebuff";
  version = "0.2.39";
  src = fetchurl {
    url = "https://registry.npmjs.org/freebuff/-/freebuff-${finalAttrs.version}.tgz";
    hash = "sha256-a9+IBLEDpCblexQtvIESh9oqd3xcCubh1KjTZxVBAkU=";
  };
  nodejs = nodejs_24;
  npmDepsHash = "sha256-EkAl6UJApM8R2tnlf3XlO5OKpw/kRtMBJilwivaKxns=";
  npmFlags = [ "--ignore-scripts" ];
  dontNpmBuild = true;
  postPatch = ''
    ${lib.getExe jq} 'del(.devDependencies, .scripts)' package.json > package.json.tmp
    mv package.json.tmp package.json
    cp ${./freebuff-package-lock.json} package-lock.json
  '';

  meta = {
    description = "Freebuff, terminal coding agent";
    homepage = "https://freebuff.com";
    license = lib.licenses.mit;
    mainProgram = "freebuff";
  };
})
