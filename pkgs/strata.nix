{ appimageTools
, fetchurl
, lib
, patch
}:

let
  version = "0.2.42";

  src = fetchurl {
    url = "https://github.com/Niko1221/Strata/releases/download/v${version}/Strata-${version}-linux-x86_64.AppImage";
    sha256 = "sha256-dXmKAGM2UMWHRgwrpE6VYLeq59PM7g49jmSv1znypkQ=";
  };

  # extract + wrap by hand instead of wrapType2: its internal extract forwards only
  # pname/version/src, so a postExtract there is dropped silently.
  unpacked = appimageTools.extract {
    pname = "strata";
    inherit version src;
    postExtract = ''
      patch -p1 -d "$out" < ${../patches/strata-0.2.40-muse-image-cache.patch}
    '';
  };
in
appimageTools.wrapAppImage {
  pname = "strata";
  inherit version;

  src = unpacked;

  # bundled gstreamer libs in the AppImage link libstdc++, absent from the
  # default FHS env
  extraPkgs = pkgs: [ pkgs.stdenv.cc.cc.lib ];

  meta = with lib; {
    description = "Local AI inference engine with an OpenAI/Anthropic-compatible localhost API";
    homepage = "https://github.com/Niko1221/Strata";
    license = licenses.mit;
    platforms = platforms.linux;
    mainProgram = "strata-desktop";
  };
}
