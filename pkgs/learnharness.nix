{ appimageTools, fetchurl, lib, nix-update-script, python3, runCommand, writeShellScript }:

let
  pname = "learnharness";
  version = "0.9.2";

  src = fetchurl {
    url = "https://github.com/amosblomqvist/learnharness/releases/download/v${version}/LearnHarness-${version}-x86_64.AppImage";
    sha256 = "sha256-93VO18L1H/A22zT+KFXCEXO218V9L8kbFKglNUjM5a4=";
  };

  contents = appimageTools.extract { inherit pname version src; };

  # upstream ships no freepi provider (its own CLI carries one), so the bundle
  # gets one: pi-ai registry + the app's key table. Fails the build if a
  # marker moves, rather than shipping an app that silently lacks the provider
  patched = runCommand "${pname}-${version}-freepi-appdir" {
    nativeBuildInputs = [ python3 ];
  } ''
    cp -a ${contents} $out
    chmod -R u+w $out
    ${python3}/bin/python3 ${./learnharness-freepi-patch.py} $out ${./learnharness-freepi-models.json}
  '';

  # the app's key store is a file, so the freepi token is copied in first
  launcher = writeShellScript "${pname}-launcher" ''
    ${python3}/bin/python3 ${./learnharness-freepi-sync.py} || true
    # the appimage env has its own /etc, so bwrap cannot chdir into /etc/nixos
    cd "''${HOME:-/}"
    exec "$(dirname "$0")/.${pname}-appimage" "$@"
  '';
in
appimageTools.wrapAppImage {
  name = "${pname}-${version}";
  src = patched;

  # electron + a bundled node server with prebuilt .node addons (sharp,
  # napi-rs canvas, resvg, sherpa-onnx), so the FHS env has to supply the
  # shared libs the appimage expects from the host
  extraPkgs = p: with p; [
    alsa-lib
    at-spi2-atk
    atk
    cairo
    cups
    dbus
    expat
    glib
    gtk3
    libgbm
    libxkbcommon
    nspr
    nss
    pango
    systemd
    libX11
    libXcomposite
    libXdamage
    libXext
    libXfixes
    libXrandr
    libxcb
    stdenv.cc.cc
  ];

  extraInstallCommands = ''
    mkdir -p $out/share/applications $out/share/pixmaps
    install -m 444 -D ${patched}/learnharness.png $out/share/pixmaps/${pname}.png
    install -m 444 -D ${patched}/learnharness.desktop $out/share/applications/${pname}.desktop
    substituteInPlace $out/share/applications/${pname}.desktop \
      --replace-fail 'Exec=AppRun' 'Exec=${pname}'

    mv $out/bin/${pname}-${version} $out/bin/.${pname}-appimage
    install -m 555 ${launcher} $out/bin/${pname}
  '';

  passthru = {
    updateScript = nix-update-script { };
  };

  meta = {
    description = "Agent harness for learning: adaptive teaching, practice, and a persistent knowledge graph";
    homepage = "https://github.com/amosblomqvist/learnharness";
    changelog = "https://github.com/amosblomqvist/learnharness/releases/tag/v${version}";
    license = lib.licenses.agpl3Only;
    mainProgram = pname;
    platforms = lib.platforms.linux;
    sourceProvenance = with lib.sourceTypes; [ binaryNativeCode ];
  };
}
