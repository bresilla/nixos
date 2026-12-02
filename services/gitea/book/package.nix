{ gitea, fetchFromGitHub }:

let
  version = "2.3.1";
  module = "github.com/pelletier/go-toml/v2@v${version}";
  toml = fetchFromGitHub {
    owner = "pelletier";
    repo = "go-toml";
    tag = "v${version}";
    hash = "sha256-12PFm89E8GI2toBpEZWp+VaAlywI6yBoPjz421GhMu4=";
  };
in gitea.overrideAttrs (previous: {
  preBuild = (previous.preBuild or "") + ''
    substituteInPlace routers/web/repo/wiki.go \
      --replace-fail 'func Wiki(ctx *context.Context) {' 'func Wiki(ctx *context.Context) {
      if renderRepositoryBook(ctx) {
        return
      }'
    install -m644 ${./book.go} routers/web/repo/repository_book.go
    go mod edit -require=${module} -replace=${module}=${toml}
  '';
})
