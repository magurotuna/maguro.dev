{
  description = "Development environment for maguro.dev";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs = { self, nixpkgs, flake-utils }:
    flake-utils.lib.eachDefaultSystem (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
      in
      {
        devShells.default = pkgs.mkShell {
          buildInputs = with pkgs; [
            # Node.js and npm. The Vite+ CLI (`vp`) comes from the `vite-plus`
            # devDependency, so run it with `npx vp`.
            nodejs_24

            # For Playwright tests (browser automation)
            # Uncomment if you need to run playwright tests locally
            # playwright-driver.browsers
          ];

          shellHook = ''
            echo "maguro.dev development environment"
            echo "Node.js: $(node --version)"
            echo ""
            echo "Run 'npm ci' to install dependencies"
          '';
        };
      }
    );
}
