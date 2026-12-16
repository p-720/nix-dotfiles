{ appimageTools, fetchurl, lib }:

let
  pname = "spawn";
  version = "0.7.159";

  # upstream has no versioned download URL - only a "latest" alias, so bumping
  # the version means re-prefetching this same URL
  src = fetchurl {
    url = "https://spawnfile.io/desktop/releases/Spawn-latest.AppImage";
    sha256 = "sha256-ibO4pX6y5BKXtNDlh2v9DVX58wynNAUANKBECwI4eAs=";
  };

  contents = appimageTools.extractType2 { inherit pname version src; };
in
appimageTools.wrapType2 {
  inherit pname version src;

  # wrapType2 only provides the FHS env, the desktop file/icon stay in the image
  extraInstallCommands = ''
    install -m 444 -D ${contents}/spawn-desktop.png $out/share/pixmaps/spawn-desktop.png
    install -m 444 -D ${contents}/spawn-desktop.desktop $out/share/applications/${pname}.desktop
    substituteInPlace $out/share/applications/${pname}.desktop \
      --replace-fail 'Exec=AppRun --no-sandbox %U' 'Exec=${pname} %U'
  '';

  meta = {
    description = "Spawn desktop app (Discord-clan file sharing)";
    homepage = "https://spawnfile.io";
    license = lib.licenses.unfree;
    mainProgram = pname;
    platforms = lib.platforms.linux;
    sourceProvenance = with lib.sourceTypes; [ binaryNativeCode ];
  };
}
