{ appimageTools, lib, fetchurl, makeDesktopItem, pkgs }:

let
  pname = "antigravity-manager";
  version = "5.0.3";

  src = fetchurl {
    url =
      "https://github.com/lbjlaq/Antigravity-Manager/releases/download/v${version}/Antigravity.Tools_${version}_amd64.AppImage";
    sha256 = "sha256-mlMInJc3XmNuQmofauubBHoJ5Dsgucmkc2tnubNrB28=";
  };

  appimageContents = appimageTools.extractType2 { inherit pname version src; };
in appimageTools.wrapType2 rec {
  inherit pname version src;

  extraPkgs = pkgs: with pkgs; [ ];

  # WebKit picks EGL via the nvidia external-platform hooks; the FHS env's own
  # empty /etc hides the host's, so GBM init fails and the app aborts.
  extraBwrapArgs = [
    "--ro-bind-try /etc/egl/egl_external_platform.d /etc/egl/egl_external_platform.d"
  ];

  desktopItem = makeDesktopItem {
    name = pname;
    exec = pname;
    icon = pname;
    desktopName = "Antigravity Manager";
    genericName = "Settings Manager";
    categories = [ "Utility" ];
  };

  extraInstallCommands = ''
    install -m 444 -D ${desktopItem}/share/applications/${pname}.desktop $out/share/applications/${pname}.desktop
  '';

  meta = with lib; {
    description = "Antigravity Manager";
    platforms = [ "x86_64-linux" ];
    license = licenses.unfree;
    mainProgram = pname;
  };
}
