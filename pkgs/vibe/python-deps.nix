{
  lib,
  buildPythonPackage,
  fetchurl,
  anyio,
  h11,
  truststore,
  certifi,
  idna,
  pydantic,
  typing-extensions,
}:

let
  # Upstream builds these with hatchling + uv-dynamic-versioning, which nixpkgs
  # does not package. They are pure-Python wheels, so install them as such
  # instead of rebuilding from the sdist.
  wheel =
    {
      pname,
      version,
      path,
      hash,
      dependencies ? [ ],
    }:
    buildPythonPackage {
      inherit pname version dependencies;
      format = "wheel";
      src = fetchurl {
        url = "https://files.pythonhosted.org/packages/${path}/${builtins.replaceStrings [ "-" ] [ "_" ] pname}-${version}-py3-none-any.whl";
        inherit hash;
      };
      doCheck = false;
      meta = {
        description = "Pinned dependency of mistral-vibe, packaged from its PyPI wheel";
        homepage = "https://pypi.org/project/${pname}/";
        license = lib.licenses.bsd3;
      };
    };
in
rec {
  httpcore2 = wheel {
    pname = "httpcore2";
    version = "2.16.0";
    path = "af/c2/ce417c397afa5181f0e3c6ff01a4d01639414e1adef08730d97571297151";
    hash = "sha256-XENYMZ8mAtmErZMYLJ/uUWDyLp2nur3ahwpefE4tw08=";
    dependencies = [
      h11
      truststore
    ];
  };

  httpx2 = wheel {
    pname = "httpx2";
    version = "2.16.0";
    path = "7b/3d/2e4bc4fd1ef9770871669adb348d612a6e4786b303a23f9935b81c48dd60";
    hash = "sha256-/SxdeQno2G/pLVMCDDEMoOTkMbg4wgfFdUubvwMI1Jo=";
    dependencies = [
      anyio
      certifi
      httpcore2
      idna
      truststore
    ];
  };

  mcp-types = wheel {
    pname = "mcp-types";
    version = "2.3.0";
    path = "ce/48/32583066b155bb5d4507e7887dc88ee23118cc4de8e2a12870c49719e2a8";
    hash = "sha256-lo79va7fqwatrkDTeKNDlfEJDFkh1L48nN4oOq922R0=";
    dependencies = [
      pydantic
      typing-extensions
    ];
  };
}
