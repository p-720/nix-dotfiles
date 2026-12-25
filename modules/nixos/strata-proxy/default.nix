{ config, lib, pkgs, ... }:

with lib;
let
  cfg = config.modules.strataProxy;

  # the person's Strata model directory: instance configs (each load writes a new one with a fresh
  # random API key) and state.json (the share-port API key clients already have) are 0600 there, so
  # this has to run as that user, not as a DynamicUser
  user = cfg.user or config.user;

  python = pkgs.python3.withPackages (ps: [ ps.pillow ]);

  proxy = pkgs.runCommand "strata-direct-proxy" { } ''
    mkdir -p $out/bin
    install -m 0644 ${./proxy.py} $out/bin/strata-direct-proxy.py
  '';
in {
  options.modules.strataProxy = {
    enable = mkOption {
      type = types.bool;
      default = false;
      example = true;
      description = ''
        Put a proxy in front of the Strata engine's own API server so API clients are not held to
        the host gateway's hard-coded 12 MiB request-body cap (apps/host/server/index.mjs
        readBody(req, 12*1024*1024)), which answers HTTP 500 for a turn carrying several pictures.
      '';
    };

    bind = mkOption {
      type = types.str;
      default = "0.0.0.0";
      example = "127.0.0.1";
      description = ''
        0.0.0.0 matches the exposure Strata's own share port already has, and clients still present
        the same API key. Use 127.0.0.1 to keep it on the machine and reach it over an SSH forward.
      '';
    };

    port = mkOption {
      type = types.port;
      default = 18600;
      description = "The port API clients point at instead of Strata's share port.";
    };

    maxBodyMiB = mkOption {
      type = types.ints.positive;
      default = 256;
      description = ''
        Request-body ceiling for this proxy. 256 matches serve/server.py CHUNKED_BODY_MAX, the
        engine's own limit; asking for more than that only moves the refusal from this proxy to the
        engine.
      '';
    };

    engineTimeoutSeconds = mkOption {
      type = types.ints.positive;
      default = 600;
      description = ''
        Idle window on the engine connection. A turn may take as long as it needs as long as bytes
        keep coming; this only fires when the engine goes silent. Without it a request the engine
        never answers hangs forever and the client holds the model-slot lease with it.
      '';
    };

    maxImagePixels = mkOption {
      type = types.ints.unsigned;
      default = 320000;
      description = ''
        Downscale inline base64 images exceeding this pixel count (0 disables). Capping by pixels
        rather than only by longest edge matters for NemoChonk's GPU Pixtral encoder: it raises the
        attention head-chunk count (1 -> 2 -> 4 -> 8 -> 16) to fill up to 1 GiB of S+P scores, so
        1024 px and 896 px still allocate >1 GiB of activation scratch in fp32. 320000 px keeps
        the worst-case fp32 activation allocation around ~584 MiB across aspect ratios (~390 MiB in
        bf16), down from ~1893 MiB for a 1280x1584 screenshot.
      '';
    };

    maxImageSide = mkOption {
      type = types.ints.positive;
      default = 1540;
      description = ''
        Downscale inline base64 images whose longest edge exceeds this many pixels. 1540 matches
        ncx_load_image_rgb's built-in MAX_SIDE in strata-nemochonk.
      '';
    };

    user = mkOption {
      type = types.nullOr types.str;
      default = null;
      description = "Whose ~/.strata to read. Defaults to the host's config.user.";
    };
  };

  config = mkIf cfg.enable {
    systemd.services.strata-proxy = {
      description = "Strata engine API proxy (no 12 MiB request-body cap)";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      wantedBy = [ "multi-user.target" ];

      environment = {
        STRATA_PROXY_BIND = cfg.bind;
        STRATA_PROXY_PORT = toString cfg.port;
        STRATA_MAX_BODY_MIB = toString cfg.maxBodyMiB;
        STRATA_ENGINE_TIMEOUT = toString cfg.engineTimeoutSeconds;
        STRATA_MAX_IMAGE_PIXELS = toString cfg.maxImagePixels;
        STRATA_MAX_IMAGE_SIDE = toString cfg.maxImageSide;
        STRATA_DATA_DIR = "/home/${user}/.strata/data";
      };

      serviceConfig = {
        ExecStart = "${python}/bin/python3 ${proxy}/bin/strata-direct-proxy.py";
        # named User here, not `inherit user`: inherit would take the let-bound name and write a
        # lowercase serviceConfig.user, which is not the option systemd reads
        User = user;
        Restart = "always";
        RestartSec = 3;
        NoNewPrivileges = true;
        # ProtectSystem=strict would make the user's home unreadable, and the instance configs are in it
        ProtectSystem = "full";
        ProtectHome = false;
        PrivateTmp = true;
      };
    };
  };
}
