{
  lib,
  buildPythonPackage,
  fetchurl,
}:

# httpx2 2.16.0 requires idna>=3.18, but the pinned nixpkgs only has 3.13.
# Pure-Python wheel, installed the same way as the packages in python-deps.nix.
buildPythonPackage rec {
  pname = "idna";
  version = "3.22";
  format = "wheel";

  src = fetchurl {
    url = "https://files.pythonhosted.org/packages/30/a7/caf58945e4b58d65a2e1600a58874c054186ed409c4ea39de423a0862dcb/${pname}-${version}-py3-none-any.whl";
    hash = "sha256-MaMa8TMtcQA4NLunXWrONrXGiTKifoA9dF0/sOeJiOQ=";
  };

  doCheck = false;

  meta = {
    description = "Internationalized Domain Names in Applications (IDNA)";
    homepage = "https://github.com/kjd/idna";
    license = lib.licenses.bsd3;
  };
}
