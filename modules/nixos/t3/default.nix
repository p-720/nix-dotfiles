{ config, lib, pkgs, ... }:

with lib;
let cfg = config.modules.t3;
    # T3 ships a Debian-style chrome-headless-shell. NixOS has no /usr/lib, so the
    # binary dies with 22 missing libs and the preview tab never opens. These are
    # exactly the libs `ldd` on that binary wants.
    browserLibs = lib.makeLibraryPath [
      pkgs.glib
      pkgs.at-spi2-core
      pkgs.dbus
      pkgs.nss
      pkgs.nspr
      pkgs.alsa-lib
      pkgs.mesa
      pkgs.libgbm
      pkgs.libx11
      pkgs.libxcb
      pkgs.libxcomposite
      pkgs.libxdamage
      pkgs.libxext
      pkgs.libxfixes
      pkgs.libxrandr
      pkgs.libxkbcommon
      pkgs.expat
      pkgs.systemd
    ];

in {
  options.modules.t3 = {
    enable = mkOption {
      type = types.bool;
      default = false;
      description = ''
        Make T3 Code's bundled preview browser find its shared libraries.
      '';
    };
  };

  config = mkIf cfg.enable {
    # asDropin, not a unit definition: T3 rewrites its own t3code.service on every
    # update, so a full replacement would be clobbered and take env overrides with it.
    systemd.user.units."t3code.service" = {
      overrideStrategy = "asDropin";
      unitConfig.Description = "T3 Code server";
      serviceConfig.Environment = "LD_LIBRARY_PATH=${browserLibs}";
    };
  };
}
