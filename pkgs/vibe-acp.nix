{
  lib,
  stdenv,
  fetchurl,
  autoPatchelfHook,
  makeWrapper,
  gnutar,
  bash,
  coreutils,
  gitMinimal,
  uv,
  zlib,
  libffi,
  openssl,
  alsa-lib,
  libpulseaudio,
}:

stdenv.mkDerivation (finalAttrs: {
  pname = "mistral-vibe-acp";
  version = "3.2.9";

  src = fetchurl {
    url = "https://github.com/mistralai/mistral-vibe/releases/download/v${finalAttrs.version}/vibe-acp-linux-x86_64-${finalAttrs.version}.tar.gz";
    hash = "sha256-Q3S+UWELkefSius433iP7jgvMtQIHaMsUODbSoAT+tI=";
  };

  nativeBuildInputs = [
    autoPatchelfHook
    gnutar
    makeWrapper
  ];
  buildInputs = [
    stdenv.cc.cc.lib
    zlib
    libffi
    openssl
    alsa-lib
    libpulseaudio
  ];

  dontUnpack = true;
  dontStrip = true;

  installPhase = ''
    runHook preInstall
    mkdir -p "$out/libexec/vibe-acp" "$out/bin"
    tar -xzf "$src" -C "$out/libexec/vibe-acp" --no-same-owner
    chmod +x "$out/libexec/vibe-acp/vibe-acp"
    makeWrapper "$out/libexec/vibe-acp/vibe-acp" "$out/bin/vibe-acp" \
      --prefix PATH : ${lib.makeBinPath [ bash coreutils gitMinimal uv ]}
    runHook postInstall
  '';

  meta = {
    description = "Wrapped standalone ACP server for Mistral Vibe";
    homepage = "https://github.com/mistralai/mistral-vibe";
    changelog = "https://github.com/mistralai/mistral-vibe/releases/tag/v${finalAttrs.version}";
    license = lib.licenses.asl20;
    mainProgram = "vibe-acp";
    platforms = [ "x86_64-linux" ];
  };
})
